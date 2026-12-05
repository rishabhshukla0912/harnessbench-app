/**
 * Inspect AI eval logs to a HarnessBench runs file.
 *
 * Each log is one harness: the same task run with a different solver, model or config.
 * Each sample epoch becomes one run. A sample passes when the chosen scorer says so, and
 * that verdict reaches the grader as `outcome.scores[scorer]` through a `score_passed` check.
 * Tool events become `tool_call` and `tool_result` events, with Inspect's error types mapped
 * to HarnessBench error kinds, so the diagnosis can cite them.
 *
 * Pure and dependency-free: the CLI (src/cli/import-inspect.ts) reads `.json` and `.eval`
 * logs from disk, and the app passes in parsed `.json` logs.
 * Field names follow inspect_ai's `EvalLog`, `EvalSample`, `ToolEvent` and `ModelEvent`.
 */

import { RUNS_KIND, type RunsFile } from "./ingest.ts";

type Json = Record<string, unknown>;

export type InspectImportOptions = {
  /** Scorer whose value decides pass or fail. Default: the first scorer on the first sample. */
  scorer?: string;
  /** A numeric score at or above this passes. Default 1. */
  passThreshold?: number;
  /** Experiment name. Default: built from the task and harness names. */
  name?: string;
  /** Display name per log, in order. Default: model, plus solver when logs share a model. */
  harnessNames?: string[];
};

export type InspectImportResult = { runs: RunsFile; dropped: string[] } | { error: string };

const LIMITS = { tasks: 500, runs: 5000, harnesses: 10, events: 2000, answer: 20000, error: 2000 };

/** Inspect's ToolCallError types to HarnessBench error kinds. Unlisted types are reported as failures with no kind. */
const TOOL_ERROR_KIND: Record<string, string> = {
  timeout: "timeout",
  parsing: "invalid_args",
  sandbox_unavailable: "unavailable",
  limit: "budget",
  output_limit: "invalid_result",
};

/** EvalSampleLimit types to HarnessBench error kinds. */
const LIMIT_KIND: Record<string, string> = {
  message: "step_limit",
  turn: "step_limit",
  token: "budget",
  cost: "budget",
  context: "budget",
  time: "timeout",
  working: "timeout",
};

export function isInspectLog(raw: unknown): boolean {
  if (!raw || typeof raw !== "object") return false;
  const record = raw as Json;
  return typeof record.eval === "object" && record.eval !== null && "task" in (record.eval as Json);
}

/** "C", true, or a number at or above the threshold passes. "I", "P", "N", false, NaN and anything else fail. */
export function scorePassed(value: unknown, threshold = 1): boolean {
  if (value === "C" || value === true) return true;
  if (typeof value === "number") return Number.isFinite(value) && value >= threshold;
  if (typeof value === "string" && value.trim() !== "" && !Number.isNaN(Number(value))) return Number(value) >= threshold;
  return false;
}

function text(value: unknown, max: number): string | undefined {
  if (value == null) return undefined;
  if (typeof value === "string") return value.slice(0, max);
  if (Array.isArray(value)) {
    const parts = value
      .map((part) => (part && typeof part === "object" && typeof (part as Json).text === "string" ? ((part as Json).text as string) : ""))
      .filter(Boolean);
    return parts.join("\n").slice(0, max) || undefined;
  }
  return JSON.stringify(value).slice(0, max);
}

function answerOf(sample: Json): string | undefined {
  const output = sample.output as Json | undefined;
  if (!output) return undefined;
  if (typeof output.completion === "string" && output.completion) return output.completion.slice(0, LIMITS.answer);
  const choice = Array.isArray(output.choices) ? (output.choices[0] as Json | undefined) : undefined;
  const message = choice?.message as Json | undefined;
  return text(message?.content, LIMITS.answer);
}

function tokensOf(sample: Json): number | undefined {
  const usage = sample.model_usage as Record<string, Json> | undefined;
  if (!usage || typeof usage !== "object") return undefined;
  let total = 0;
  let any = false;
  for (const entry of Object.values(usage)) {
    if (entry && typeof entry.total_tokens === "number") {
      total += entry.total_tokens;
      any = true;
    }
  }
  return any ? Math.round(total) : undefined;
}

function startOf(events: Json[]): number | null {
  for (const event of events) {
    if (typeof event.timestamp === "string") {
      const ms = Date.parse(event.timestamp);
      if (!Number.isNaN(ms)) return ms;
    }
  }
  return null;
}

function timeOf(event: Json, start: number | null): number {
  if (typeof event.working_start === "number" && Number.isFinite(event.working_start)) return Math.max(0, event.working_start * 1000);
  if (start != null && typeof event.timestamp === "string") {
    const ms = Date.parse(event.timestamp);
    if (!Number.isNaN(ms)) return Math.max(0, ms - start);
  }
  return 0;
}

type RunEvent = RunsFile["runs"][number]["events"][number];

function eventsOf(sample: Json): RunEvent[] {
  const raw = Array.isArray(sample.events) ? (sample.events as Json[]) : [];
  const start = startOf(raw);
  const out: RunEvent[] = [];
  let last = 0;
  for (const event of raw) {
    const t = timeOf(event, start);
    last = Math.max(last, t);
    if (event.event === "model") {
      out.push({ type: "model_call", t, ok: !event.error, ...(event.error ? { error: text(event.error, LIMITS.error) } : {}) });
    } else if (event.event === "tool") {
      const id = typeof event.id === "string" && event.id ? event.id.slice(0, 120) : `call-${out.length}`;
      const tool = typeof event.function === "string" && event.function ? event.function.slice(0, 120) : "unknown";
      const error = event.error as Json | null | undefined;
      out.push({ id, type: "tool_call", t, tool, args: event.arguments });
      const kind = error && typeof error.type === "string" ? TOOL_ERROR_KIND[error.type] : undefined;
      const end = typeof event.working_time === "number" ? t + event.working_time * 1000 : t;
      last = Math.max(last, end);
      out.push({
        parent: id,
        type: "tool_result",
        tool,
        t: end,
        ok: !error && event.failed !== true,
        ...(error ? { error: text(error.message, LIMITS.error) ?? String(error.type ?? "error") } : {}),
        ...(kind ? { errorKind: kind as RunEvent["errorKind"] } : {}),
      });
    } else if (event.event === "error") {
      const error = event.error as Json | undefined;
      out.push({ type: "error", t, error: text(error?.message, LIMITS.error) ?? "error" });
    }
  }
  const limit = sample.limit as Json | undefined;
  if (limit && typeof limit.type === "string") {
    const kind = LIMIT_KIND[limit.type];
    out.push({
      type: "error",
      t: last,
      error: `Inspect ${limit.type} limit reached${limit.limit != null ? ` (${String(limit.limit)})` : ""}`,
      ...(kind ? { errorKind: kind as RunEvent["errorKind"] } : {}),
    });
  }
  const sampleError = sample.error as Json | undefined;
  if (sampleError) out.push({ type: "error", t: last, error: text(sampleError.message, LIMITS.error) ?? "sample error" });
  // Keep the tail when a run is too long: the end of a run is where the diagnosis looks for
  // unrecovered errors and limits.
  const kept = out.length > LIMITS.events ? out.slice(out.length - LIMITS.events) : out;
  // Ids must be unique within a run, and a result must point at a call that was kept.
  // One pass in order: a result follows its own call, so it takes that call's (possibly renamed) id.
  const used = new Set<string>();
  const current = new Map<string, string>();
  for (const event of kept) {
    if (event.type === "tool_call" && event.id) {
      let id = event.id;
      for (let n = 2; used.has(id); n++) id = `${event.id.slice(0, 110)}-${n}`;
      used.add(id);
      current.set(event.id, id);
      event.id = id;
    } else if (event.type === "tool_result" && event.parent) {
      const id = current.get(event.parent);
      if (id) event.parent = id;
      else delete event.parent;
    }
  }
  return kept;
}

function harnessConfig(log: Json): Record<string, unknown> {
  const spec = (log.eval ?? {}) as Json;
  const plan = (log.plan ?? {}) as Json;
  const config: Record<string, unknown> = { model: spec.model };
  if (spec.model_args && Object.keys(spec.model_args as Json).length) config.model_args = spec.model_args;
  if (spec.solver) config.solver = spec.solver;
  if (spec.solver_args && Object.keys(spec.solver_args as Json).length) config.solver_args = spec.solver_args;
  if (Array.isArray(plan.steps) && plan.steps.length)
    config.plan = (plan.steps as Json[]).map((step) => ({ solver: step.solver, params: step.params ?? {} }));
  if (plan.config && Object.keys(plan.config as Json).length) config.generate = plan.config;
  if (spec.task_args && Object.keys(spec.task_args as Json).length) config.task_args = spec.task_args;
  return config;
}

function slug(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 100) || "harness";
}

/** Convert two or more Inspect eval logs (parsed JSON, samples included) into one runs file. */
export function importInspectLogs(logs: unknown[], options: InspectImportOptions = {}): InspectImportResult {
  if (logs.length < 2) return { error: "Give at least two Inspect logs: one per harness to compare." };
  if (logs.length > LIMITS.harnesses) return { error: `At most ${LIMITS.harnesses} logs, one per harness.` };
  for (const [index, log] of logs.entries()) {
    if (!isInspectLog(log)) return { error: `Log ${index + 1} is not an Inspect eval log (no eval.task).` };
    const samples = (log as Json).samples;
    if (!Array.isArray(samples) || !samples.length)
      return { error: `Log ${index + 1} has no samples. Read it with samples included (the header alone is not enough).` };
  }
  const parsed = logs as Json[];
  const taskNames = [...new Set(parsed.map((log) => String((log.eval as Json).task)))];

  const firstScores = ((parsed[0].samples as Json[])[0].scores ?? {}) as Json;
  const scorer = options.scorer ?? Object.keys(firstScores)[0];
  if (!scorer) return { error: "The first sample has no scores. Score the logs first (inspect score), or name a scorer." };
  const threshold = options.passThreshold ?? 1;

  const models = parsed.map((log) => String((log.eval as Json).model ?? "model"));
  const sameModel = new Set(models).size === 1;
  const names = parsed.map((log, index) => {
    if (options.harnessNames?.[index]) return options.harnessNames[index];
    const spec = log.eval as Json;
    const solver = spec.solver ? String(spec.solver) : null;
    if (sameModel) return solver ?? `${models[index]} #${index + 1}`;
    return solver ? `${models[index]} / ${solver}` : models[index];
  });
  const ids: string[] = [];
  for (const name of names) {
    let id = slug(name);
    for (let n = 2; ids.includes(id); n++) id = `${slug(name)}-${n}`;
    ids.push(id);
  }
  if (new Set(names).size !== names.length) {
    for (let i = 0; i < names.length; i++) names[i] = `${names[i]} (${ids[i]})`;
  }

  // task id -> harness index -> sorted samples by epoch
  const byTask = new Map<string, Json[][]>();
  const missingScore: string[] = [];
  parsed.forEach((log, h) => {
    for (const sample of log.samples as Json[]) {
      const task = String(sample.id).slice(0, 120);
      const scores = (sample.scores ?? {}) as Json;
      if (!(scorer in scores)) {
        missingScore.push(`${ids[h]}:${task}`);
        continue;
      }
      if (!byTask.has(task)) byTask.set(task, parsed.map(() => []));
      byTask.get(task)![h].push(sample);
    }
  });
  if (missingScore.length && byTask.size === 0)
    return { error: `No sample has a "${scorer}" score. Scorers on the first sample: ${Object.keys(firstScores).join(", ") || "none"}.` };

  const dropped: string[] = [];
  if (missingScore.length) dropped.push(`${missingScore.length} samples without a "${scorer}" score were left out.`);
  const tasks: RunsFile["tasks"] = [];
  const runs: RunsFile["runs"] = [];
  let unevenEpochs = 0;
  for (const [task, perHarness] of byTask) {
    if (perHarness.some((samples) => samples.length === 0)) {
      dropped.push(`Task ${task} is missing on ${perHarness.filter((s) => !s.length).length} of ${ids.length} harnesses.`);
      continue;
    }
    const epochs = Math.min(100, ...perHarness.map((samples) => samples.length));
    if (perHarness.some((samples) => samples.length !== epochs)) unevenEpochs += 1;
    tasks.push({ id: task, name: task, checks: [{ type: "score_passed", scorer }] });
    perHarness.forEach((samples, h) => {
      const ordered = [...samples].sort((a, b) => Number(a.epoch ?? 0) - Number(b.epoch ?? 0)).slice(0, epochs);
      ordered.forEach((sample, trial) => {
        const scoreValue = ((sample.scores as Json)[scorer] as Json | undefined)?.value;
        const tokens = tokensOf(sample);
        const time = typeof sample.total_time === "number" ? sample.total_time : null;
        runs.push({
          task,
          harness: ids[h],
          trial,
          ...(typeof sample.started_at === "string" ? { startedAt: sample.started_at } : {}),
          ...(tokens != null ? { tokens } : {}),
          ...(time != null ? { durationMs: Math.round(time * 1000) } : {}),
          events: eventsOf(sample),
          outcome: {
            ...(answerOf(sample) ? { answer: answerOf(sample) } : {}),
            scores: { [scorer]: scorePassed(scoreValue, threshold) },
          },
        });
      });
    });
  }
  if (unevenEpochs) dropped.push(`${unevenEpochs} tasks had different epoch counts across logs; each was cut to the smallest count.`);
  if (!tasks.length) return { error: "No task appears in every log, so nothing can be compared." };
  if (tasks.length > LIMITS.tasks) return { error: `${tasks.length} tasks; the runs format holds at most ${LIMITS.tasks}.` };
  if (runs.length > LIMITS.runs) return { error: `${runs.length} runs; the runs format holds at most ${LIMITS.runs}.` };

  const name = options.name ?? `${taskNames.join(", ")}: ${names.join(" vs ")}`.slice(0, 200);
  return {
    runs: {
      kind: RUNS_KIND,
      version: 1,
      name,
      note: `Imported from Inspect AI logs. Pass = scorer "${scorer}" is C, true, or a number at or above ${threshold}.${dropped.length ? ` ${dropped.join(" ")}` : ""}`.slice(0, 2000),
      tasks,
      harnesses: ids.map((id, index) => ({ id, name: names[index].slice(0, 120), config: harnessConfig(parsed[index]) })),
      runs,
    },
    dropped,
  };
}
