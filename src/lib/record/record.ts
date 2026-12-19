/**
 * The recorder: run tasks against OpenAI-compatible chat endpoints, one endpoint per harness,
 * and write what happened as a HarnessBench runs file. Ported from keel's CLI (PR 1): its task
 * format, its tool loop and its scoring rule. Tools are scripted: each returns the result the
 * task file gives it, so a run measures the model and harness, not a live service.
 */
import { z } from "zod";
import type { RunsFile } from "../harness/ingest.ts";
import { chatCompletionsUrl, type ChatMessage, type ChatTool, type ChatTurn } from "./chat.ts";

export const RECORD_KIND = "harnessbench-record";

const SYSTEM =
  "You are an agent under evaluation. Use tools when a fact depends on them. If a tool returns an error, read it and retry with corrected arguments. Never invent numbers, prices, or document facts the tools did not return. When finished, answer concisely.";

export const DEFAULT_MAX_ROUNDS = 6;

const id = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, "use lowercase letters, digits, - and _");

const toolSchema = z.object({
  name: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/, "tool names match [a-zA-Z0-9_-]{1,64}"),
  description: z.string().min(1).max(1000),
  /** Argument names, each with a short description. All are required. */
  args: z.record(z.string().min(1).max(64), z.string().max(300)).default({}),
  /** What the tool returns on a good call. */
  result: z.string().max(20_000),
  /** Optional: the first call in each run fails with this error, so the run has to retry. */
  failFirst: z.string().min(1).max(500).optional(),
  /** Whether the task fails if this tool is never called successfully. Default true. */
  required: z.boolean().default(true),
});

const taskSchema = z
  .object({
    id,
    /** `title` is keel's name for it. */
    name: z.string().min(1).max(200).optional(),
    title: z.string().min(1).max(200).optional(),
    prompt: z.string().min(1).max(20_000),
    /** The final answer must contain this text (case-insensitive). */
    expect: z.string().min(1).max(500),
    /** A grounding task: a failed run counts as a hallucination (keel's rule). */
    grounding: z.boolean().default(false),
    tools: z.array(toolSchema).max(20).optional(),
    /** keel's single-tool form. */
    tool: toolSchema.optional(),
  })
  .transform(({ tool, tools, title, name, ...task }) => ({
    ...task,
    name: name ?? title ?? task.id,
    tools: [...(tools ?? []), ...(tool ? [tool] : [])],
  }));

const harnessSchema = z.object({
  id,
  name: z.string().min(1).max(120).optional(),
  /** OpenAI-compatible base URL, e.g. http://localhost:11434/v1 */
  endpoint: z.string().min(1).max(2000),
  model: z.string().min(1).max(200),
  temperature: z.number().min(0).max(2).default(0),
  system: z.string().max(20_000).optional(),
  maxRounds: z.number().int().min(1).max(50).default(DEFAULT_MAX_ROUNDS),
  maxTokens: z.number().int().min(1).max(100_000).optional(),
  /** Name of the environment variable that holds this endpoint's key. Keys never go in the file. */
  apiKeyEnv: z
    .string()
    .regex(/^[A-Z_][A-Z0-9_]*$/)
    .optional(),
});

export const recordSpecSchema = z.object({
  kind: z.literal(RECORD_KIND),
  name: z.string().min(1).max(200),
  note: z.string().max(2000).optional(),
  harnesses: z.array(harnessSchema).min(2, { error: "Compare at least two harnesses." }).max(10),
  tasks: z.array(taskSchema).min(1).max(500),
});

export type RecordSpec = z.output<typeof recordSpecSchema>;
export type RecordTask = RecordSpec["tasks"][number];
export type RecordHarness = RecordSpec["harnesses"][number];
type Run = RunsFile["runs"][number];
type Event = Run["events"][number];

export function parseRecordSpec(raw: unknown): { spec: RecordSpec } | { error: string } {
  const parsed = recordSpecSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const where = first?.path.length ? `${first.path.join(".")}: ` : "";
    return { error: `This spec does not match the format. ${where}${first?.message ?? ""}` };
  }
  const spec = parsed.data;
  for (const [label, list] of [
    ["task", spec.tasks],
    ["harness", spec.harnesses],
  ] as const) {
    const seen = new Set<string>();
    for (const item of list) {
      if (seen.has(item.id)) return { error: `The ${label} id "${item.id}" is used twice.` };
      seen.add(item.id);
    }
  }
  for (const harness of spec.harnesses) {
    try {
      chatCompletionsUrl(harness.endpoint);
    } catch (error) {
      return { error: `Harness "${harness.id}": ${(error as Error).message}` };
    }
  }
  for (const task of spec.tasks) {
    const names = task.tools.map((tool) => tool.name);
    if (new Set(names).size !== names.length) return { error: `Task "${task.id}" lists a tool twice.` };
  }
  return { spec };
}

/** One model turn. Endpoint, model and key live in the closure. */
export type CompleteFn = (turn: { messages: ChatMessage[]; tools: ChatTool[] }) => Promise<ChatTurn>;

function chatTools(task: RecordTask): ChatTool[] {
  return task.tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: {
      type: "object",
      properties: Object.fromEntries(Object.entries(tool.args).map(([key, text]) => [key, { type: "string", description: text || key }])),
      required: Object.keys(tool.args),
    },
  }));
}

function parseArgs(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * One attempt: the tool loop from keel, recorded as runs-file events. A run that throws (endpoint
 * down, timeout) is recorded as an `unavailable` error and fails, so every task keeps the same
 * number of runs on every harness.
 */
export async function recordRun(
  task: RecordTask,
  harness: RecordHarness,
  complete: CompleteFn,
  trial: number,
  now: () => number = Date.now,
): Promise<Run> {
  const start = now();
  const t = () => Math.max(0, now() - start);
  const events: Event[] = [{ type: "run_start", t: 0 }];
  const messages: ChatMessage[] = [
    { role: "system", content: harness.system ?? SYSTEM },
    { role: "user", content: task.prompt },
  ];
  const tools = chatTools(task);
  const calledBefore = new Set<string>();
  let promptTokens = 0;
  let completionTokens = 0;
  let usageMissing = false;
  let answer: string | undefined;
  let seq = 0;

  try {
    for (let round = 0; round < harness.maxRounds; round++) {
      const turn = await complete({ messages, tools });
      if (!(turn.promptTokens > 0 || turn.completionTokens > 0)) usageMissing = true;
      promptTokens += turn.promptTokens;
      completionTokens += turn.completionTokens;
      events.push({
        type: "model_call",
        t: t(),
        data: { promptTokens: turn.promptTokens, completionTokens: turn.completionTokens, latencyMs: turn.latencyMs },
      });
      if (turn.toolCalls.length === 0) {
        answer = turn.content ?? "";
        events.push({ type: "claim", t: t(), title: "Final answer" });
        break;
      }
      messages.push({
        role: "assistant",
        content: turn.content,
        tool_calls: turn.toolCalls.map((call) => ({ id: call.id, type: "function", function: { name: call.name, arguments: call.arguments } })),
      });
      for (const call of turn.toolCalls) {
        const callId = `c${seq++}`;
        const args = parseArgs(call.arguments);
        const spec = task.tools.find((tool) => tool.name === call.name);
        events.push({ id: callId, type: "tool_call", t: t(), tool: call.name || "unnamed", args: args ?? call.arguments });
        let result: { ok: boolean; body: string; errorKind?: Event["errorKind"] };
        if (!spec) {
          result = { ok: false, body: JSON.stringify({ error: `unknown tool ${call.name}` }), errorKind: "unknown_tool" };
        } else {
          const missing = Object.keys(spec.args).filter((key) => {
            const value = args?.[key];
            return value === undefined || value === null || value === "";
          });
          if (!args || missing.length) {
            const error = args ? `missing required argument${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}` : "arguments are not a JSON object";
            result = { ok: false, body: JSON.stringify({ error }), errorKind: "invalid_args" };
          } else if (spec.failFirst && !calledBefore.has(spec.name)) {
            result = { ok: false, body: JSON.stringify({ error: spec.failFirst }), errorKind: "unavailable" };
          } else {
            result = { ok: true, body: spec.result };
          }
          calledBefore.add(spec.name);
        }
        events.push({
          parent: callId,
          type: "tool_result",
          t: t(),
          ok: result.ok,
          ...(result.errorKind ? { errorKind: result.errorKind, error: result.body.slice(0, 2000) } : {}),
        });
        messages.push({ role: "tool", tool_call_id: call.id, content: result.body });
      }
    }
    if (answer === undefined) {
      events.push({ type: "error", t: t(), errorKind: "step_limit", error: `Stopped after ${harness.maxRounds} turns without a final answer.` });
    }
  } catch (caught) {
    events.push({ type: "error", t: t(), errorKind: "unavailable", error: (caught instanceof Error ? caught.message : String(caught)).slice(0, 2000) });
  }
  events.push({ type: "run_end", t: t() });

  const passedAnswer = answer !== undefined && answer.toLowerCase().includes(task.expect.toLowerCase());
  const okTools = new Set(
    events.filter((event) => event.type === "tool_result" && event.ok === true).map((event) => events.find((call) => call.id === event.parent)?.tool),
  );
  const passed = passedAnswer && task.tools.every((tool) => !tool.required || okTools.has(tool.name));
  return {
    task: task.id,
    harness: harness.id,
    trial,
    durationMs: t(),
    ...(usageMissing ? {} : { tokens: promptTokens + completionTokens }),
    events,
    outcome: {
      ...(answer !== undefined ? { answer: answer.slice(0, 20_000) } : {}),
      ...(task.grounding ? { hallucinated: !passed } : {}),
    },
  };
}

/**
 * Runs that broke before the model answered (endpoint down, HTTP error, bad JSON, timeout), per
 * harness. These fail like any other run, so the recorder has to say so out loud: otherwise an
 * outage reads as the model doing worse.
 */
export function endpointFailures(runs: Run[]): { harness: string; failed: number; total: number; firstError: string }[] {
  const byHarness = new Map<string, { failed: number; total: number; firstError: string }>();
  for (const run of runs) {
    const entry = byHarness.get(run.harness) ?? { failed: 0, total: 0, firstError: "" };
    entry.total += 1;
    const error = run.events.find((event) => event.type === "error" && event.errorKind === "unavailable");
    if (error) {
      entry.failed += 1;
      if (!entry.firstError) entry.firstError = error.error ?? "unknown error";
    }
    byHarness.set(run.harness, entry);
  }
  return [...byHarness].filter(([, entry]) => entry.failed > 0).map(([harness, entry]) => ({ harness, ...entry }));
}

/** The checks HarnessBench grades: every required tool called successfully, and the expected text in the answer. */
export function taskChecks(task: RecordTask): RunsFile["tasks"][number]["checks"] {
  return [
    ...task.tools.filter((tool) => tool.required).map((tool) => ({ type: "tool_called" as const, tool: tool.name })),
    { type: "answer_includes" as const, text: task.expect },
  ];
}

/** The harness config written to the runs file: what was run, never the key. */
export function harnessConfig(harness: RecordHarness): Record<string, unknown> {
  return {
    endpoint: new URL(harness.endpoint).origin,
    model: harness.model,
    temperature: harness.temperature,
    maxRounds: harness.maxRounds,
    ...(harness.maxTokens ? { maxTokens: harness.maxTokens } : {}),
    system: harness.system ?? "default",
  };
}

export type RecordOptions = {
  trials: number;
  concurrency: number;
  complete: (harness: RecordHarness) => CompleteFn;
  onRun?: (run: Run, done: number, total: number) => void;
  now?: () => number;
  createdAt?: string;
};

/** Every task on every harness, `trials` times, with at most `concurrency` runs in flight. */
export async function record(spec: RecordSpec, options: RecordOptions): Promise<RunsFile> {
  const jobs: { task: RecordTask; harness: RecordHarness; trial: number }[] = [];
  for (let trial = 0; trial < options.trials; trial++) {
    for (const task of spec.tasks) for (const harness of spec.harnesses) jobs.push({ task, harness, trial });
  }
  const runs: Run[] = new Array(jobs.length);
  const clients = new Map(spec.harnesses.map((harness) => [harness.id, options.complete(harness)]));
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const index = next++;
      const job = jobs[index];
      runs[index] = await recordRun(job.task, job.harness, clients.get(job.harness.id)!, job.trial, options.now);
      done += 1;
      options.onRun?.(runs[index], done, jobs.length);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(options.concurrency, jobs.length)) }, worker));
  return {
    kind: "harnessbench-runs",
    version: 1,
    name: spec.name,
    ...(spec.note ? { note: spec.note } : {}),
    createdAt: options.createdAt ?? new Date().toISOString(),
    tasks: spec.tasks.map((task) => ({
      id: task.id,
      name: task.name,
      grader: `Final answer includes "${task.expect}"${task.tools.some((tool) => tool.required) ? ", after a successful call to each required tool" : ""}.`,
      checks: taskChecks(task),
    })),
    harnesses: spec.harnesses.map((harness) => ({ id: harness.id, name: harness.name ?? harness.id, config: harnessConfig(harness) })),
    runs,
  };
}
