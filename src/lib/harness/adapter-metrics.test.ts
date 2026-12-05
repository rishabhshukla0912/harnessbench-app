import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { adapterMetrics, runHallucinated, runRecovered, toolCallAccuracy } from "./adapter-metrics.ts";
import { parseRunsFile, type RunsFile } from "./ingest.ts";
import type { ExecutionRun } from "./types.ts";

type Ev = RunsFile["runs"][number]["events"][number];

function file(
  input: { task: string; harness: string; events: Ev[]; passed: boolean; tokens?: number; hallucinated?: boolean }[],
): ExecutionRun[] {
  // The importer needs two harnesses. Single-harness fixtures get a copy under "pad", dropped again below.
  const single = new Set(input.map((run) => run.harness)).size === 1;
  const runs = single ? [...input, ...input.map((run) => ({ ...run, harness: "pad" }))] : input;
  const tasks = [...new Set(runs.map((run) => run.task))];
  const harnesses = [...new Set(runs.map((run) => run.harness))];
  const parsed = parseRunsFile(
    {
      kind: "harnessbench-runs",
      version: 1,
      name: "adapter metrics fixture",
      tasks: tasks.map((id) => ({ id, name: id, checks: [{ type: "tests_passed" }] })),
      harnesses: harnesses.map((id) => ({ id, name: id, config: { id } })),
      runs: runs.map((run) => ({
        task: run.task,
        harness: run.harness,
        events: run.events,
        ...(run.tokens === undefined ? {} : { tokens: run.tokens }),
        outcome: {
          testsPassed: run.passed,
          ...(run.hallucinated === undefined ? {} : { hallucinated: run.hallucinated }),
        },
      })),
    },
    "2026-12-05T00:00:00.000Z",
  );
  if ("error" in parsed) assert.fail(parsed.error);
  return parsed.experiment.runs.filter((run) => !run.harnessVersionId.endsWith(":pad"));
}

const ok = (t: number, id: string): Ev[] => [
  { id, type: "tool_call", t, tool: "search", ok: true },
  { parent: id, type: "tool_result", t: t + 1, ok: true },
];
const fail = (
  t: number,
  id: string,
  errorKind: "timeout" | "invalid_args" | "unknown_tool" = "timeout",
): Ev[] => [
  { id, type: "tool_call", t, tool: "search" },
  { parent: id, type: "tool_result", t: t + 1, ok: false, errorKind },
];

describe("recovery rate", () => {
  it("counts a run that errored, then succeeded on a later call, and passed", () => {
    const [run] = file([
      { task: "a", harness: "x", events: [...fail(0, "c1"), ...ok(10, "c2")], passed: true },
    ]);
    assert.deepEqual(runRecovered(run), { sawToolError: true, recovered: true });
  });
  it("does not count a run that errored and failed, even with a later good call", () => {
    const [run] = file([
      { task: "a", harness: "x", events: [...fail(0, "c1"), ...ok(10, "c2")], passed: false },
    ]);
    assert.deepEqual(runRecovered(run), { sawToolError: true, recovered: false });
  });
  it("does not count a pass with no later successful tool event", () => {
    const [run] = file([
      { task: "a", harness: "x", events: [...ok(0, "c0"), ...fail(10, "c1")], passed: true },
    ]);
    assert.deepEqual(runRecovered(run), { sawToolError: true, recovered: false });
  });
  it("a run with no tool error is not an opportunity", () => {
    const [run] = file([{ task: "a", harness: "x", events: ok(0, "c1"), passed: true }]);
    assert.deepEqual(runRecovered(run), { sawToolError: false, recovered: false });
  });
});

describe("tool-call accuracy", () => {
  it("marks calls wrong only for unknown_tool or invalid_args", () => {
    const [run] = file([
      {
        task: "a",
        harness: "x",
        events: [
          ...ok(0, "c1"),
          ...fail(10, "c2", "invalid_args"),
          ...fail(20, "c3", "unknown_tool"),
          ...fail(30, "c4", "timeout"),
        ],
        passed: false,
      },
    ]);
    assert.deepEqual(toolCallAccuracy(run), { calls: 4, accurate: 2 });
  });
  it("counts a result with no call in the trace as its own call", () => {
    const [run] = file([
      {
        task: "a",
        harness: "x",
        events: [
          { type: "tool_result", t: 0, tool: "search", ok: false, errorKind: "invalid_args" },
        ],
        passed: false,
      },
    ]);
    assert.deepEqual(toolCallAccuracy(run), { calls: 1, accurate: 0 });
  });
});

describe("adapterMetrics", () => {
  const runs = file([
    // Task a: x passes 1 of 3, y 3 of 3. Task b: x 0 of 3, y 2 of 3.
    { task: "a", harness: "x", events: [...fail(0, "c1"), ...ok(10, "c2")], passed: true },
    { task: "a", harness: "x", events: fail(0, "c1", "invalid_args"), passed: false },
    { task: "a", harness: "x", events: ok(0, "c1"), passed: false },
    { task: "b", harness: "x", events: fail(0, "c1"), passed: false },
    { task: "b", harness: "x", events: ok(0, "c1"), passed: false },
    { task: "b", harness: "x", events: ok(0, "c1"), passed: false },
    { task: "a", harness: "y", events: ok(0, "c1"), passed: true },
    { task: "a", harness: "y", events: ok(0, "c1"), passed: true },
    { task: "a", harness: "y", events: [...fail(0, "c1"), ...ok(10, "c2")], passed: true },
    { task: "b", harness: "y", events: ok(0, "c1"), passed: true },
    { task: "b", harness: "y", events: ok(0, "c1"), passed: true },
    { task: "b", harness: "y", events: ok(0, "c1"), passed: false },
  ]);
  const ids = [...new Set(runs.map((run) => run.harnessVersionId))];

  it("computes unbiased pass@1 and pass@k per task, then averages", () => {
    const x = adapterMetrics(runs, ids[0]);
    assert.equal(x.samplesPerTask, 3);
    assert.equal(x.k, 3);
    // pass@1: (1/3 + 0) / 2. pass@3: (1 + 0) / 2.
    assert.ok(Math.abs(x.passAt1! - 1 / 6) < 1e-12);
    assert.ok(Math.abs(x.passAtK! - 0.5) < 1e-12);
    const y = adapterMetrics(runs, ids[1], 2);
    // pass@2 for a = 1, for b with n=3, c=2: 1 − C(1,2)/C(3,2) = 1.
    assert.equal(y.k, 2);
    assert.equal(y.passAtK, 1);
  });

  it("aggregates recovery and tool accuracy", () => {
    const x = adapterMetrics(runs, ids[0]);
    assert.deepEqual(x.recovery, { opportunities: 3, recovered: 1, rate: 1 / 3 });
    assert.deepEqual(x.toolAccuracy, { calls: 7, accurate: 6, rate: 6 / 7 });
    const y = adapterMetrics(runs, ids[1]);
    assert.deepEqual(y.recovery, { opportunities: 1, recovered: 1, rate: 1 });
  });

  it("one attempt per task leaves pass@k empty and k at 1", () => {
    const single = file([{ task: "a", harness: "x", events: ok(0, "c1"), passed: true }]);
    const m = adapterMetrics(single, single[0].harnessVersionId);
    assert.equal(m.k, 1);
    assert.equal(m.passAtK, null);
    assert.equal(m.passAt1, 1);
  });

  it("no tool events means no rates rather than a perfect score", () => {
    const quiet = file([
      { task: "a", harness: "x", events: [{ type: "claim", t: 0 }], passed: true },
    ]);
    const m = adapterMetrics(quiet, quiet[0].harnessVersionId);
    assert.equal(m.recovery.rate, null);
    assert.equal(m.toolAccuracy.rate, null);
  });
});

describe("efficiency", () => {
  it("is passing runs per 1,000 tokens", () => {
    const runs = file([
      { task: "a", harness: "x", events: ok(0, "c1"), passed: true, tokens: 1500 },
      { task: "b", harness: "x", events: ok(0, "c1"), passed: false, tokens: 500 },
    ]);
    const m = adapterMetrics(runs, runs[0].harnessVersionId);
    // Success rate 0.5 over a mean of 1,000 tokens.
    assert.deepEqual(m.efficiency, { runs: 2, passed: 1, tokens: 2000, perThousandTokens: 0.5 });
  });

  it("is null when any run does not report tokens", () => {
    const runs = file([
      { task: "a", harness: "x", events: ok(0, "c1"), passed: true, tokens: 1000 },
      { task: "b", harness: "x", events: ok(0, "c1"), passed: true },
    ]);
    const m = adapterMetrics(runs, runs[0].harnessVersionId);
    assert.equal(m.efficiency.perThousandTokens, null);
  });

  it("is null with no runs", () => {
    const runs = file([{ task: "a", harness: "x", events: ok(0, "c1"), passed: true, tokens: 10 }]);
    assert.equal(adapterMetrics(runs, "nobody").efficiency.perThousandTokens, null);
  });
});

describe("hallucination rate", () => {
  const unknown: Ev[] = [
    { id: "c1", type: "tool_call", t: 0, tool: "made_up" },
    { parent: "c1", type: "tool_result", t: 1, ok: false, errorKind: "unknown_tool" },
  ];

  it("counts unknown-tool calls and runs the file marks hallucinated, over all runs", () => {
    const runs = file([
      { task: "a", harness: "x", events: unknown, passed: false },
      { task: "b", harness: "x", events: ok(0, "c1"), passed: true, hallucinated: true },
      { task: "c", harness: "x", events: ok(0, "c1"), passed: true, hallucinated: false },
      { task: "d", harness: "x", events: ok(0, "c1"), passed: true },
    ]);
    assert.deepEqual(
      runs.map((run) => runHallucinated(run)),
      [true, true, false, false],
    );
    const m = adapterMetrics(runs, runs[0].harnessVersionId);
    assert.deepEqual(m.hallucination, { runs: 4, hallucinated: 2, judged: 2, rate: 0.5 });
  });

  it("an unknown-tool call counts even when the grader said grounded", () => {
    const [run] = file([{ task: "a", harness: "x", events: unknown, passed: false, hallucinated: false }]);
    assert.equal(runHallucinated(run), true);
  });

  it("reads null from files that do not report it, and is null with no runs", () => {
    const [run] = file([{ task: "a", harness: "x", events: ok(0, "c1"), passed: true }]);
    assert.equal(run.hallucinated, null);
    assert.equal(adapterMetrics([], "nobody").hallucination.rate, null);
  });
});
