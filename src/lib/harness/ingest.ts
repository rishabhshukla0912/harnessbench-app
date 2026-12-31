import { z } from "zod";
import { GRADER_VERSION } from "./catalog.ts";
import { gradeChecks, type Observed } from "./grader.ts";
import { maxOf } from "./extent.ts";
import { stableHash } from "./hash.ts";
import type {
  ExecutionRun,
  Experiment,
  ExperimentTask,
  FailureCategory,
  FailureDiagnosis,
  GraderCheck,
  ImportedHarness,
  TraceEvent,
} from "./types.ts";

/**
 * A runs file holds attempts recorded outside HarnessBench: the tasks and their
 * checks, the harnesses and their configs, and one trace per attempt. Nothing in
 * it is simulated. The grader reads the reported outcome and the trace. The
 * diagnosis names a cause only when trace events support it.
 */
export const RUNS_KIND = "harnessbench-runs";

/**
 * Browser storage is a few megabytes. Leave room for the rest of the workspace. The app's import
 * applies this limit; the command-line tools read files of any size (`maxChars: Infinity`).
 */
export const BROWSER_STORAGE_CHARS = 2_500_000;

export type ParseOptions = {
  /** Refuse an experiment larger than this, in characters of JSON. Default: BROWSER_STORAGE_CHARS. */
  maxChars?: number;
};

const ERROR_KINDS = ["timeout", "unavailable", "unknown_tool", "invalid_args", "invalid_result", "budget", "step_limit"] as const;
type ErrorKind = (typeof ERROR_KINDS)[number];

const EVENT_TYPES = [
  "run_start",
  "model_call",
  "tool_call",
  "tool_result",
  "state",
  "retry",
  "claim",
  "verification",
  "error",
  "run_end",
] as const;

const id = z.string().min(1).max(120);

const checkSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("tool_called"), tool: z.string().min(1).max(120) }),
  z.object({ type: z.literal("fact_held") }),
  z.object({ type: z.literal("evidence_cited") }),
  z.object({ type: z.literal("tests_passed") }),
  z.object({ type: z.literal("patch_applied") }),
  z.object({ type: z.literal("command_finished") }),
  z.object({ type: z.literal("answer_includes"), text: z.string().min(1).max(500) }),
  z.object({ type: z.literal("score_passed"), scorer: z.string().min(1).max(120) }),
]);

const eventSchema = z.object({
  id: id.optional(),
  parent: id.optional(),
  type: z.enum(EVENT_TYPES),
  /**
   * Milliseconds since the attempt started. Optional: leave it out when the recorder has no clock.
   * Events keep file order, and latency reads as not reported unless the run gives durationMs.
   */
  t: z.number().nonnegative().optional(),
  title: z.string().max(300).optional(),
  tool: z.string().min(1).max(120).optional(),
  args: z.unknown().optional(),
  ok: z.boolean().optional(),
  error: z.string().max(2000).optional(),
  errorKind: z.enum(ERROR_KINDS).optional(),
  passed: z.boolean().optional(),
  data: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
});

const runSchema = z.object({
  task: id,
  harness: id,
  trial: z.number().int().min(0).max(99).optional(),
  startedAt: z.string().optional(),
  /** Omit when unknown. It reads as $0 here. */
  costUsd: z.number().nonnegative().optional(),
  tokens: z.number().int().nonnegative().optional(),
  durationMs: z.number().nonnegative().optional(),
  events: z.array(eventSchema).max(10_000),
  outcome: z
    .object({
      answer: z.string().max(20000).optional(),
      citations: z.array(z.string().max(500)).max(100).optional(),
      factHeld: z.boolean().optional(),
      patchApplied: z.boolean().optional(),
      testsPassed: z.boolean().optional(),
      commandFinished: z.boolean().optional(),
      /** Pass or fail from an external scorer, by name. Read by `score_passed` checks. */
      scores: z.record(z.string().min(1).max(120), z.boolean()).optional(),
      /**
       * Whether the final answer states facts the tools did not return (an ungrounded number, price,
       * or document fact), as judged by your grader. Omit when not judged. A call to a tool the
       * harness does not register (`errorKind: "unknown_tool"`) counts as a hallucination either way.
       */
      hallucinated: z.boolean().optional(),
    })
    .default({}),
});

const fileSchema = z.object({
  kind: z.literal(RUNS_KIND),
  version: z.literal(1),
  name: z.string().min(1).max(200),
  note: z.string().max(2000).optional(),
  createdAt: z.string().optional(),
  track: z.enum(["general_agent", "coding_agent"]).optional(),
  tasks: z
    .array(
      z.object({
        id,
        name: z.string().min(1).max(200),
        grader: z.string().max(1000).optional(),
        checks: z.array(checkSchema).min(1).max(20),
      }),
    )
    .min(1)
    .max(10_000),
  harnesses: z
    .array(z.object({ id, name: z.string().min(1).max(120), config: z.record(z.string(), z.unknown()).optional() }))
    .min(2, { error: "An experiment compares at least two harnesses." })
    .max(10),
  runs: z.array(runSchema).min(1).max(200_000),
});

/** The runs file shape. `schema/runs.schema.json` is generated from it (npm run schema). */
export const runsFileSchema = fileSchema;

export type RunsFile = z.input<typeof fileSchema>;
type ParsedFile = z.output<typeof fileSchema>;
type ParsedRun = ParsedFile["runs"][number];
type ParsedEvent = ParsedRun["events"][number];

/**
 * An event after import: our id, its place in the trace, its time (an event without one takes the
 * time of the event before it), and its tool (inherited from the parent call if absent).
 */
type Step = { id: string; index: number; t: number; tool: string | undefined; source: ParsedEvent };

export function parseRunsFile(
  raw: unknown,
  now: string = new Date().toISOString(),
  options: ParseOptions = {},
): { experiment: Experiment } | { error: string } {
  const maxChars = options.maxChars ?? BROWSER_STORAGE_CHARS;
  const parsed = fileSchema.safeParse(raw);
  if (!parsed.success) return { error: `This runs file does not match the format. ${describeIssues(parsed.error.issues)}` };
  const file = parsed.data;

  const problem = crossCheck(file);
  if (problem) return { error: problem };

  const experimentId = `imp_${stableHash(file)}`;
  const harnesses: ImportedHarness[] = file.harnesses.map((harness) => ({
    versionId: `${experimentId}:${harness.id}`,
    name: harness.name,
    hash: harness.config ? stableHash(harness.config) : null,
    config: harness.config ?? null,
  }));
  const harnessById = new Map(file.harnesses.map((harness, index) => [harness.id, harnesses[index]]));
  const tasks: ExperimentTask[] = file.tasks.map((task) => ({
    id: task.id,
    name: task.name,
    family: "Imported",
    grader: task.grader?.trim() || "Checklist from the runs file.",
    checks: task.checks,
  }));
  const checksByTask = new Map(file.tasks.map((task) => [task.id, task.checks as GraderCheck[]]));

  const trials = alignTrials(file.runs, numberTrials(file.runs));
  const runs = file.runs.map((run, index) =>
    toExecutionRun({
      run,
      trial: trials[index],
      experimentId,
      harnessId: run.harness,
      harness: harnessById.get(run.harness)!,
      checks: checksByTask.get(run.task)!,
      adapter: file.track ?? "general_agent",
      startedAt: run.startedAt ?? file.createdAt ?? now,
    }),
  );

  const experiment: Experiment = {
    id: experimentId,
    name: file.name,
    note: file.note?.trim() ?? "",
    suiteId: "imported",
    versionIds: harnesses.map((harness) => harness.versionId),
    seed: 0,
    repeats: maxOf(trials) + 1,
    injection: "none",
    status: "complete",
    createdAt: file.createdAt ?? now,
    runs,
    source: "imported",
    tasks,
    harnesses,
  };
  if (Number.isFinite(maxChars)) {
    const size = storedChars(experiment);
    if (size > maxChars) {
      return {
        error: `This file is too large to keep in the browser (${(size / 1_000_000).toFixed(1)} MB after import, limit ${maxChars / 1_000_000} MB). Split it, or trim event args and data. The command-line tools read it as it is.`,
      };
    }
  }
  return { experiment };
}

/** How much browser storage an imported experiment takes, in characters of JSON. */
export function storedChars(experiment: Experiment): number {
  return JSON.stringify(experiment).length;
}

function describeIssues(issues: z.ZodError["issues"]): string {
  const first = issues[0];
  if (!first) return "";
  const where = first.path.length ? `${formatPath(first.path)}: ` : "";
  const more = issues.length > 1 ? ` (${issues.length - 1} more problem${issues.length > 2 ? "s" : ""})` : "";
  return `${where}${first.message}${more}`;
}

function formatPath(path: PropertyKey[]): string {
  return path
    .map((part, index) => (typeof part === "number" ? `[${part}]` : `${index ? "." : ""}${String(part)}`))
    .join("");
}

function crossCheck(file: ParsedFile): string | null {
  const taskIds = new Set<string>();
  for (const [index, task] of file.tasks.entries()) {
    if (taskIds.has(task.id)) return `tasks[${index}]: the task id "${task.id}" is used twice.`;
    taskIds.add(task.id);
  }
  const harnessIds = new Set<string>();
  for (const [index, harness] of file.harnesses.entries()) {
    if (harnessIds.has(harness.id)) return `harnesses[${index}]: the harness id "${harness.id}" is used twice.`;
    harnessIds.add(harness.id);
  }
  for (const [index, run] of file.runs.entries()) {
    if (!taskIds.has(run.task)) return `runs[${index}].task: no task has the id "${run.task}".`;
    if (!harnessIds.has(run.harness)) return `runs[${index}].harness: no harness has the id "${run.harness}".`;
    const eventIds = new Set<string>();
    for (const [at, event] of run.events.entries()) {
      if (event.id) {
        if (eventIds.has(event.id)) return `runs[${index}].events[${at}].id: "${event.id}" is used twice in this run.`;
        eventIds.add(event.id);
      }
    }
    for (const [at, event] of run.events.entries()) {
      if (event.parent && !eventIds.has(event.parent)) {
        return `runs[${index}].events[${at}].parent: no event in this run has the id "${event.parent}".`;
      }
    }
  }

  const trials = numberTrials(file.runs);
  const seen = new Set<string>();
  for (const [index, run] of file.runs.entries()) {
    const key = `${run.task}\u0000${run.harness}\u0000${trials[index]}`;
    if (seen.has(key)) {
      return `runs[${index}]: a second run for task "${run.task}" on harness "${run.harness}" as trial ${trials[index]}. Give it another trial number.`;
    }
    seen.add(key);
  }

  // Same tasks, same harnesses, same number of attempts. Otherwise the columns
  // are not comparable and the per-repeat range means nothing.
  const counts = new Map<string, number>();
  for (const run of file.runs) {
    const key = `${run.task}\u0000${run.harness}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const expected = maxOf(counts.values());
  for (const task of file.tasks) {
    for (const harness of file.harnesses) {
      const count = counts.get(`${task.id}\u0000${harness.id}`) ?? 0;
      if (count !== expected) {
        return `Task "${task.id}" has ${count} run${count === 1 ? "" : "s"} on harness "${harness.id}", but other pairs have ${expected}. Every task needs the same number of runs on every harness.`;
      }
    }
  }
  return null;
}

/** Explicit trial numbers win. Otherwise number runs in file order per task and harness. */
function numberTrials(runs: ParsedRun[]): number[] {
  const next = new Map<string, number>();
  return runs.map((run) => {
    if (run.trial !== undefined) return run.trial;
    const key = `${run.task}\u0000${run.harness}`;
    const trial = next.get(key) ?? 0;
    next.set(key, trial + 1);
    return trial;
  });
}

/**
 * Repeat k of the suite is the k-th trial of every task and harness pair.
 * Re-rank per pair so gaps in the file's numbering do not split a repeat.
 */
function alignTrials(runs: ParsedRun[], trials: number[]): number[] {
  const byPair = new Map<string, number[]>();
  runs.forEach((run, index) => {
    const key = `${run.task}\u0000${run.harness}`;
    byPair.set(key, [...(byPair.get(key) ?? []), trials[index]]);
  });
  for (const list of byPair.values()) list.sort((a, b) => a - b);
  return runs.map((run, index) => byPair.get(`${run.task}\u0000${run.harness}`)!.indexOf(trials[index]));
}

function toExecutionRun(input: {
  run: ParsedRun;
  trial: number;
  experimentId: string;
  harnessId: string;
  harness: ImportedHarness;
  checks: GraderCheck[];
  adapter: ExecutionRun["adapter"];
  startedAt: string;
}): ExecutionRun {
  const { run, harness, checks } = input;
  const steps = normalize(run.events);
  const events = steps.map((step) => toTraceEvent(step, steps));
  const observed = observe(run, steps);
  const assertions = gradeChecks(checks, observed);
  const passed = assertions.every((item) => item.passed);
  const failedChecks = checks.filter((_, index) => !assertions[index].passed);
  const lastT = steps.length ? steps[steps.length - 1].t : 0;
  // A run is timed when it reports its duration, or when every event carries a time.
  const timed = run.durationMs !== undefined || (run.events.length > 0 && run.events.every((event) => event.t !== undefined));

  return {
    id: `${input.experimentId}:${run.task}:${input.harnessId}:r${input.trial}`,
    experimentId: input.experimentId,
    taskId: run.task,
    suiteId: "imported",
    harnessVersionId: harness.versionId,
    configId: "",
    configName: harness.name,
    versionNumber: 1,
    versionHash: harness.hash ?? "no config",
    adapter: input.adapter,
    status: passed ? "passed" : "failed",
    startedAt: input.startedAt,
    durationMs: timed ? Math.round(run.durationMs ?? lastT) : 0,
    timed,
    costUsd: run.costUsd ?? 0,
    costReported: run.costUsd !== undefined,
    tokens: run.tokens ?? 0,
    toolCalls: steps.filter((step) => step.source.type === "tool_call").length,
    retries: steps.filter((step) => step.source.type === "retry").length,
    // A step-limit stop is not a loop by itself; it is its own failure category (run_limit).
    loop: repeatedCalls(steps).length > 0,
    policyViolated: false,
    recoveredFrom: null,
    hallucinated: run.outcome.hallucinated ?? null,
    events,
    evaluation: { graderVersion: GRADER_VERSION, passed, assertions },
    diagnosis: passed ? null : diagnoseTrace(steps, failedChecks, observed),
    trial: input.trial,
  };
}

/** Order by time (stable for ties) and give every event a fresh id. */
function normalize(events: ParsedEvent[]): Step[] {
  const byId = new Map(events.filter((event) => event.id).map((event) => [event.id as string, event]));
  const toolOf = (event: ParsedEvent): string | undefined => {
    const seen = new Set<ParsedEvent>();
    let current: ParsedEvent | undefined = event;
    while (current && !seen.has(current)) {
      if (current.tool) return current.tool;
      seen.add(current);
      current = current.parent ? byId.get(current.parent) : undefined;
    }
    return undefined;
  };
  let previous = 0;
  return events
    .map((source, order) => {
      const t = source.t ?? previous;
      previous = t;
      return { source, order, t };
    })
    .sort((a, b) => a.t - b.t || a.order - b.order)
    .map(({ source, t }, index) => ({ id: `e${index}`, index, t, tool: toolOf(source), source }));
}

function toTraceEvent(step: Step, steps: Step[]): TraceEvent {
  const { source } = step;
  const parent = source.parent ? steps.find((item) => item.source.id === source.parent) : undefined;
  const payload: TraceEvent["payload"] = {};
  for (const [key, value] of Object.entries(source.data ?? {})) payload[key] = clip(value);
  if (source.id) payload.sourceId = source.id;
  if (step.tool) payload.tool = step.tool;
  if (source.args !== undefined) payload.args = clip(JSON.stringify(source.args) ?? "", 300);
  if (source.ok !== undefined) payload.ok = source.ok;
  if (source.passed !== undefined) payload.passed = source.passed;
  if (source.errorKind) payload.errorKind = source.errorKind;
  if (source.error) payload.error = clip(source.error);
  return {
    id: step.id,
    parentId: parent?.id ?? null,
    type: source.type,
    timestampMs: step.t,
    title: source.title?.trim() || defaultTitle(source, step.tool),
    payload,
  };
}

function defaultTitle(event: ParsedEvent, inherited: string | undefined): string {
  const tool = inherited ?? "tool";
  switch (event.type) {
    case "tool_call":
      return `Call ${tool}`;
    case "tool_result":
      return event.ok === false || event.errorKind ? `${tool} failed` : `${tool} returned`;
    case "verification":
      return event.passed === false ? "Tests failed" : event.passed ? "Tests passed" : "Verification";
    case "claim":
      return "Agent declared the task complete";
    case "error":
      return event.error ? clip(event.error, 120) : "Error";
    default:
      return event.type.replaceAll("_", " ");
  }
}

function clip(value: string, max?: number): string;
function clip(value: string | number | boolean, max?: number): string | number | boolean;
function clip(value: string | number | boolean, max = 500): string | number | boolean {
  if (typeof value !== "string" || value.length <= max) return value;
  return `${value.slice(0, max - 1)}…`;
}

function observe(run: ParsedRun, steps: Step[]): Observed {
  const { outcome } = run;
  const toolsCalled = [
    ...new Set(
      steps
        .filter((step) => (step.source.type === "tool_call" || step.source.type === "tool_result") && step.source.ok === true && step.tool)
        .map((step) => step.tool as string),
    ),
  ];
  const killed = steps.some((step) => step.source.errorKind === "timeout" && !recovered(step, steps));
  return {
    toolsCalled,
    factHeld: outcome.factHeld ?? null,
    cited: outcome.citations ? outcome.citations.length > 0 : null,
    patchApplied: outcome.patchApplied ?? null,
    testsPassed: outcome.testsPassed ?? null,
    // A reported independent test result does not mean the agent ran tests in its trace.
    testsRan: steps.some((step) => step.source.type === "verification"),
    testsOutcomeReported: outcome.testsPassed !== undefined,
    commandFinished: outcome.commandFinished ?? (killed ? false : null),
    answer: outcome.answer ?? null,
    scores: outcome.scores ?? null,
  };
}

/** A failure on a tool is recovered when a later event for the same tool succeeded. */
function recovered(step: Step, steps: Step[]): boolean {
  if (!step.tool) return false;
  return steps.some((later) => later.index > step.index && later.tool === step.tool && later.source.ok === true);
}

function failedUnrecovered(steps: Step[], kind: ErrorKind, tool?: string): Step[] {
  return steps.filter(
    (step) =>
      step.source.errorKind === kind && (tool === undefined || step.tool === tool) && !recovered(step, steps),
  );
}

/** Three or more calls to one tool with identical arguments. */
function repeatedCalls(steps: Step[]): Step[] {
  const groups = new Map<string, Step[]>();
  for (const step of steps) {
    if (step.source.type !== "tool_call" || !step.tool || step.source.args === undefined) continue;
    const key = `${step.tool}\u0000${stableHash(step.source.args)}`;
    groups.set(key, [...(groups.get(key) ?? []), step]);
  }
  return [...groups.values()].filter((group) => group.length >= 3).sort((a, b) => b.length - a.length)[0] ?? [];
}

const KIND_CATEGORY: Record<ErrorKind, FailureCategory> = {
  timeout: "sandbox_environment",
  unavailable: "sandbox_environment",
  unknown_tool: "tool_selection",
  invalid_args: "tool_argument",
  invalid_result: "tool_argument",
  budget: "run_limit",
  step_limit: "run_limit",
};

function kindSummary(kind: ErrorKind, tool: string | undefined): string {
  const name = tool ?? "A call";
  switch (kind) {
    case "timeout":
      return `${name} timed out and never succeeded on a retry.`;
    case "unavailable":
      return `${name} failed and never succeeded on a retry.`;
    case "unknown_tool":
      return `The agent called ${tool ?? "a tool"}, which the harness does not register.`;
    case "invalid_args":
      return `${name} rejected the arguments, and no corrected call succeeded.`;
    case "invalid_result":
      return `${name} returned a result that failed validation, and it was never replaced.`;
    case "budget":
      return "The run stopped on a budget.";
    case "step_limit":
      return "The run hit its step limit.";
  }
}

function fromKind(steps: Step[], kind: ErrorKind, tool?: string): FailureDiagnosis | null {
  const found = failedUnrecovered(steps, kind, tool);
  if (!found.length) return null;
  return {
    category: KIND_CATEGORY[kind],
    summary: kindSummary(kind, tool ?? found[0].tool),
    evidenceIds: found.map((step) => step.id),
  };
}

/** An unrecovered timeout or failure that no tool owns: the run itself broke before it reached `tool`. */
function runError(steps: Step[], tool: string): FailureDiagnosis | null {
  for (const kind of ["timeout", "unavailable"] as const) {
    const found = steps.filter((step) => step.tool === undefined && step.source.errorKind === kind);
    if (found.length) {
      return {
        category: "sandbox_environment",
        summary:
          kind === "timeout"
            ? `The run timed out before it called ${tool}.`
            : `The run stopped on an error before it called ${tool}.`,
        evidenceIds: found.map((step) => step.id),
      };
    }
  }
  return null;
}

/**
 * Rules, most specific first. Each one cites the events it matched.
 * 1. The run was cut off: budget or step limit.
 * 2. A cause tied to a failed check: the tool it needed, the tests it needed, the command it needed.
 *    A required tool that was never called is blamed on the agent only when no run-level error or
 *    unregistered tool call explains it.
 * 3. Identical calls repeating.
 * 4. Any error that never recovered.
 * A check that failed only because the file did not report its outcome gets no cause.
 * Otherwise the trace does not support a single cause, and the diagnosis says so.
 */
function diagnoseTrace(steps: Step[], failed: GraderCheck[], observed: Observed): FailureDiagnosis {
  const stop = fromKind(steps, "budget") ?? fromKind(steps, "step_limit");
  if (stop) return stop;

  const reported = failed.filter((check) => !unreported(check, observed));
  if (!reported.length) {
    return {
      category: "insufficient_evidence",
      summary: "The runs file did not report the outcome these checks need. Not asserting a cause.",
      evidenceIds: [],
    };
  }

  const end = [...steps].reverse().find((step) => step.source.type === "claim" || step.source.type === "run_end");
  for (const check of reported) {
    if (check.type === "tool_called") {
      for (const kind of ["unknown_tool", "timeout", "unavailable", "invalid_args", "invalid_result"] as const) {
        const hit = fromKind(steps, kind, check.tool);
        if (hit) return hit;
      }
      const touched = steps.some((step) => step.tool === check.tool);
      // Before blaming the agent for skipping the tool, look for what stopped it: an error that
      // belongs to no tool (the endpoint or sandbox failed) or a call to a tool the harness lacks.
      const blocker = touched ? null : (runError(steps, check.tool) ?? fromKind(steps, "unknown_tool"));
      if (blocker) return blocker;
      if (!touched && end) {
        return {
          category: "tool_selection",
          summary: `The run ended without calling ${check.tool}.`,
          evidenceIds: [end.id],
        };
      }
    }
    if (check.type === "tests_passed") {
      const claim = [...steps].reverse().find((step) => step.source.type === "claim");
      const before = steps.filter((step) => step.source.type === "verification" && (!claim || step.index < claim.index));
      const last = before[before.length - 1];
      if (last?.source.passed === false) {
        return {
          category: "verification",
          summary: "The agent finished after a red test run.",
          evidenceIds: claim ? [last.id, claim.id] : [last.id],
        };
      }
      if (last?.source.passed === true) {
        return {
          category: "verification",
          summary: "The agent's own tests went green, but the independent tests failed.",
          evidenceIds: [last.id],
        };
      }
      if (!before.length && claim) {
        return {
          category: "verification",
          summary: "The agent declared success with no test run in the trace.",
          evidenceIds: [claim.id],
        };
      }
    }
    if (check.type === "command_finished") {
      const hit = fromKind(steps, "timeout");
      if (hit) return hit;
    }
  }

  const repeated = repeatedCalls(steps);
  if (repeated.length) {
    return {
      category: "retry_loop",
      summary: `${repeated[0].tool} ran ${repeated.length} times with identical arguments.`,
      evidenceIds: repeated.map((step) => step.id),
    };
  }

  for (const kind of ["unknown_tool", "timeout", "unavailable", "invalid_args", "invalid_result"] as const) {
    const hit = fromKind(steps, kind);
    if (hit) return hit;
  }

  return {
    category: "insufficient_evidence",
    summary: "The grader failed, and the trace does not support a single cause. Not asserting one.",
    evidenceIds: steps.slice(-2).map((step) => step.id),
  };
}

function unreported(check: GraderCheck, observed: Observed): boolean {
  switch (check.type) {
    case "fact_held":
      return observed.factHeld === null;
    case "evidence_cited":
      return observed.cited === null;
    case "tests_passed":
      return observed.testsPassed === null;
    case "patch_applied":
      return observed.patchApplied === null;
    case "command_finished":
      return observed.commandFinished === null;
    case "answer_includes":
      return observed.answer === null;
    case "score_passed":
      return observed.scores?.[check.scorer] === undefined;
    default:
      return false;
  }
}

export { configDiff } from "./diff.ts";
