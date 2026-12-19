/**
 * Adapter metrics: recovery rate, unbiased pass@k, tool-call accuracy, efficiency and hallucination rate.
 * Ported from keel (src/lib/eval/engine.ts), which measured base vs fine-tuned
 * adapter runs. Here they read the same trace fields the rest of the app reads,
 * so they work on any imported runs file. keel's live-endpoint proxy is not ported.
 */
import { meanPassAtK } from "../verdict/pass-at-k.ts";
import { minOf } from "./extent.ts";
import type { ExecutionRun, TraceEvent } from "./types.ts";

/** Error kinds that mean a tool call or result failed. Budget and step limits are run-level stops, not tool errors. */
export const TOOL_ERROR_KINDS = [
  "timeout",
  "unavailable",
  "unknown_tool",
  "invalid_args",
  "invalid_result",
] as const;
/** Error kinds that mean the call itself was wrong: a tool that does not exist, or bad arguments. */
export const INACCURATE_CALL_KINDS = ["unknown_tool", "invalid_args"] as const;

export type AdapterMetrics = {
  versionId: string;
  /** Attempts per task: the smallest count over tasks. pass@k uses k up to this. */
  samplesPerTask: number;
  /** Mean over tasks of the unbiased pass@1. Null with no runs. */
  passAt1: number | null;
  /** Mean over tasks of the unbiased pass@k with k = `k`. Null when k < 2. */
  passAtK: number | null;
  k: number;
  /** Runs that saw a tool error, and of those, runs that passed after a later successful tool event. */
  recovery: { opportunities: number; recovered: number; rate: number | null };
  /** Tool calls, and of those, calls not marked unknown_tool or invalid_args on the call or its results. */
  toolAccuracy: { calls: number; accurate: number; rate: number | null };
  /**
   * keel's efficiency: passing runs per 1,000 tokens, i.e. success rate / (mean tokens / 1000).
   * Null when there are no runs, or when any run reports 0 tokens: the runs format makes
   * `tokens` optional and the importer reads a missing value as 0, so a partial count would inflate it.
   */
  efficiency: { runs: number; passed: number; tokens: number; perThousandTokens: number | null };
  /**
   * keel's hallucination rate: runs that called an unregistered tool or that the file marks
   * `outcome.hallucinated`, over all runs. `judged` counts runs whose file reported the field;
   * with none judged, only unknown-tool calls are counted, so the rate is a lower bound.
   */
  hallucination: { runs: number; hallucinated: number; judged: number; rate: number | null };
};

const isTool = (event: TraceEvent) => event.type === "tool_call" || event.type === "tool_result";

function isToolError(event: TraceEvent): boolean {
  if (!isTool(event)) return false;
  const kind = event.payload.errorKind;
  return (
    event.payload.ok === false ||
    (typeof kind === "string" && (TOOL_ERROR_KINDS as readonly string[]).includes(kind))
  );
}

/** keel's rule: a run recovered when it saw a tool error, a later tool event succeeded, and the run passed. */
export function runRecovered(run: ExecutionRun): { sawToolError: boolean; recovered: boolean } {
  const first = run.events.findIndex(isToolError);
  if (first < 0) return { sawToolError: false, recovered: false };
  const laterOk = run.events
    .slice(first + 1)
    .some((event) => isTool(event) && event.payload.ok === true);
  return { sawToolError: true, recovered: laterOk && run.evaluation.passed };
}

/**
 * keel's rule: a run hallucinated when it called a tool the harness does not register, or when its
 * grader judged the answer ungrounded (keel: a grounding task whose verifier failed).
 */
export function runHallucinated(run: ExecutionRun): boolean {
  return (
    run.hallucinated === true ||
    run.events.some((event) => isTool(event) && event.payload.errorKind === "unknown_tool")
  );
}

/** Tool calls in a run and how many were accurate. A result with no call in the trace counts as its own call. */
export function toolCallAccuracy(run: ExecutionRun): { calls: number; accurate: number } {
  const inaccurate = (event: TraceEvent) => {
    const kind = event.payload.errorKind;
    return typeof kind === "string" && (INACCURATE_CALL_KINDS as readonly string[]).includes(kind);
  };
  const callIds = new Set(
    run.events.filter((event) => event.type === "tool_call").map((event) => event.id),
  );
  let calls = 0;
  let accurate = 0;
  for (const event of run.events) {
    if (event.type === "tool_call") {
      calls += 1;
      const results = run.events.filter(
        (other) => other.type === "tool_result" && other.parentId === event.id,
      );
      if (!inaccurate(event) && !results.some(inaccurate)) accurate += 1;
    } else if (event.type === "tool_result" && !(event.parentId && callIds.has(event.parentId))) {
      calls += 1;
      if (!inaccurate(event)) accurate += 1;
    }
  }
  return { calls, accurate };
}

export function adapterMetrics(
  runs: ExecutionRun[],
  versionId: string,
  k?: number,
): AdapterMetrics {
  const mine = runs.filter((run) => run.harnessVersionId === versionId);
  const byTask = new Map<string, { n: number; c: number }>();
  let opportunities = 0;
  let recovered = 0;
  let calls = 0;
  let accurate = 0;
  let passed = 0;
  let tokens = 0;
  let tokensMissing = false;
  let hallucinated = 0;
  let judged = 0;
  for (const run of mine) {
    if (runHallucinated(run)) hallucinated += 1;
    if (typeof run.hallucinated === "boolean") judged += 1;
    if (run.evaluation.passed) passed += 1;
    tokens += run.tokens;
    if (!(run.tokens > 0)) tokensMissing = true;
    const task = byTask.get(run.taskId) ?? { n: 0, c: 0 };
    task.n += 1;
    if (run.evaluation.passed) task.c += 1;
    byTask.set(run.taskId, task);
    const r = runRecovered(run);
    if (r.sawToolError) opportunities += 1;
    if (r.recovered) recovered += 1;
    const t = toolCallAccuracy(run);
    calls += t.calls;
    accurate += t.accurate;
  }
  const tasks = [...byTask.values()];
  const samplesPerTask = minOf(tasks.map((task) => task.n));
  const kk = Math.max(1, Math.min(k ?? samplesPerTask, samplesPerTask));
  return {
    versionId,
    samplesPerTask,
    passAt1: tasks.length ? meanPassAtK(tasks, 1) : null,
    passAtK: kk >= 2 ? meanPassAtK(tasks, kk) : null,
    k: kk,
    recovery: { opportunities, recovered, rate: opportunities ? recovered / opportunities : null },
    toolAccuracy: { calls, accurate, rate: calls ? accurate / calls : null },
    efficiency: {
      runs: mine.length,
      passed,
      tokens,
      perThousandTokens: mine.length && !tokensMissing ? (passed * 1000) / tokens : null,
    },
    hallucination: {
      runs: mine.length,
      hallucinated,
      judged,
      rate: mine.length ? hallucinated / mine.length : null,
    },
  };
}
