import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { BROWSER_STORAGE_CHARS, configDiff, parseRunsFile, storedChars, type RunsFile } from "./ingest.ts";
import { summarize } from "./metrics.ts";
import { SAMPLE_RUNS } from "./sample-runs.ts";
import type { Experiment, GraderCheck } from "./types.ts";

const NOW = "2026-10-10T09:00:00.000Z";

type Run = RunsFile["runs"][number];

function file(checks: GraderCheck[], runs: Run[], extra: Partial<RunsFile> = {}): RunsFile {
  return {
    kind: "harnessbench-runs",
    version: 1,
    name: "Test",
    tasks: [{ id: "t", name: "Task", checks }],
    harnesses: [
      { id: "a", name: "A" },
      { id: "b", name: "B" },
    ],
    runs,
    ...extra,
  };
}

/** One run on harness a with the given trace, plus a passing-shaped twin on b. */
function pair(events: Run["events"], outcome: Run["outcome"] = {}): Run[] {
  return [
    { task: "t", harness: "a", costUsd: 0.01, events, outcome },
    { task: "t", harness: "b", costUsd: 0.01, events: [], outcome: {} },
  ];
}

function load(raw: unknown): Experiment {
  const result = parseRunsFile(raw, NOW);
  if ("error" in result) assert.fail(result.error);
  return result.experiment;
}

function loadError(raw: unknown): string {
  const result = parseRunsFile(raw, NOW);
  assert.ok("error" in result, "expected the file to be rejected");
  return result.error;
}

function first(raw: unknown) {
  return load(raw).runs[0];
}

describe("sample runs file", () => {
  const experiment = load(SAMPLE_RUNS);
  const byKey = new Map(experiment.runs.map((run) => [`${run.taskId}:${run.configName}`, run]));

  it("grades every attempt from the reported outcome and the trace", () => {
    const outcome = [...byKey].map(([key, run]) => `${key}=${run.status}:${run.diagnosis?.category ?? "-"}`);
    assert.deepEqual(outcome, [
      "parser-trailing-comma:Generate only=failed:verification",
      "parser-trailing-comma:Test and repair=passed:-",
      "null-guard:Generate only=passed:-",
      "null-guard:Test and repair=passed:-",
      "install-protoc:Generate only=failed:sandbox_environment",
      "install-protoc:Test and repair=passed:-",
      "private-dependency:Generate only=failed:tool_selection",
      "private-dependency:Test and repair=failed:tool_selection",
    ]);
    const [gen, verify] = experiment.versionIds.map((id) => summarize(experiment.runs, id, id));
    assert.equal(gen.successes, 1);
    assert.equal(verify.successes, 3);
  });

  it("names the specific cause", () => {
    assert.equal(
      byKey.get("parser-trailing-comma:Generate only")?.diagnosis?.summary,
      "The agent declared success with no test run in the trace.",
    );
    assert.equal(
      byKey.get("private-dependency:Generate only")?.diagnosis?.summary,
      "The run ended without calling registry_login.",
    );
    assert.equal(
      byKey.get("private-dependency:Test and repair")?.diagnosis?.summary,
      "The agent called registry_login, which the harness does not register.",
    );
    assert.equal(byKey.get("private-dependency:Generate only")?.loop, true, "three identical installs is a loop");
  });

  it("cites evidence ids that exist in the trace", () => {
    for (const run of experiment.runs) {
      const ids = new Set(run.events.map((event) => event.id));
      for (const id of run.diagnosis?.evidenceIds ?? []) assert.ok(ids.has(id), `${run.id} cites missing ${id}`);
    }
  });

  it("keeps the harness configs and hashes them", () => {
    assert.equal(experiment.source, "imported");
    assert.ok(experiment.harnesses?.every((harness) => harness.hash && harness.config));
    assert.deepEqual(
      configDiff(experiment.harnesses ?? []).map((row) => row.path),
      ["loop.maxSteps", "loop.retries", "loop.timeoutSeconds", "tools", "verify.runTests"],
    );
  });

  it("gets the same id on re-import, and a new one when the content changes", () => {
    assert.equal(load(SAMPLE_RUNS).id, experiment.id);
    assert.notEqual(load({ ...SAMPLE_RUNS, name: "Renamed" }).id, experiment.id);
  });
});

describe("grading", () => {
  it("counts a tool as called only when a call or result says ok: true", () => {
    const check: GraderCheck[] = [{ type: "tool_called", tool: "search" }];
    assert.equal(first(file(check, pair([{ type: "tool_call", t: 0, tool: "search" }]))).status, "failed");
    assert.equal(first(file(check, pair([{ type: "tool_call", t: 0, tool: "search", ok: true }]))).status, "passed");
  });

  it("lets a result inherit the tool from its parent call", () => {
    const run = first(
      file(
        [{ type: "tool_called", tool: "search" }],
        pair([
          { id: "c", type: "tool_call", t: 0, tool: "search" },
          { parent: "c", type: "tool_result", t: 10, ok: true },
        ]),
      ),
    );
    assert.equal(run.status, "passed");
    assert.equal(run.events[1].parentId, run.events[0].id);
    assert.equal(run.events[1].payload.tool, "search");
  });

  it("fails an unreported outcome without blaming the trace", () => {
    const run = first(file([{ type: "tests_passed" }], pair([{ type: "claim", t: 5 }])));
    assert.equal(run.status, "failed");
    assert.match(run.evaluation.assertions[0].detail, /Not reported/);
    assert.equal(run.diagnosis?.category, "insufficient_evidence");
    assert.deepEqual(run.diagnosis?.evidenceIds, []);
  });

  it("says independent tests failed without claiming a test run when the trace has none", () => {
    const check: GraderCheck[] = [{ type: "tests_passed" }];
    const claim: Run["events"] = [{ type: "claim", t: 5 }];
    const noTrace = first(file(check, pair(claim, { testsPassed: false })));
    assert.equal(noTrace.status, "failed");
    assert.deepEqual(noTrace.evaluation.assertions[0], {
      name: "Independent tests",
      passed: false,
      detail: "The runs file reports that the independent tests failed. No test run is in the trace.",
    });
    assert.equal(noTrace.diagnosis?.summary, "The agent declared success with no test run in the trace.");

    for (const passed of [false, true]) {
      const withTrace = first(
        file(check, pair([{ type: "verification", t: 1, passed }, ...claim], { testsPassed: false })),
      );
      assert.equal(withTrace.status, "failed");
      assert.equal(
        withTrace.evaluation.assertions[0].detail,
        "Tests ran and did not stay green with a required report.",
      );
    }

    const passed = first(file(check, pair(claim, { testsPassed: true })));
    assert.equal(passed.status, "passed");
    assert.equal(passed.evaluation.assertions[0].detail, "Hidden tests passed and a report was kept.");
  });

  it("derives a killed command only from a timeout that never recovered", () => {
    const check: GraderCheck[] = [{ type: "command_finished" }];
    const killed = first(
      file(check, pair([{ type: "tool_result", t: 9, tool: "shell", ok: false, errorKind: "timeout" }])),
    );
    assert.equal(killed.diagnosis?.category, "sandbox_environment");
    assert.match(killed.evaluation.assertions[0].detail, /missing or killed/);

    const retried = first(
      file(
        check,
        pair([
          { type: "tool_result", t: 9, tool: "shell", ok: false, errorKind: "timeout" },
          { type: "tool_result", t: 20, tool: "shell", ok: true },
        ]),
      ),
    );
    assert.match(retried.evaluation.assertions[0].detail, /Not reported/, "a recovered timeout proves nothing either way");
  });

  it("orders events by time and keeps the file's ids as sourceId", () => {
    const run = first(
      file(
        [{ type: "answer_includes", text: "x" }],
        pair([
          { id: "late", type: "claim", t: 50 },
          { id: "early", type: "model_call", t: 0 },
        ]),
      ),
    );
    assert.deepEqual(
      run.events.map((event) => event.payload.sourceId),
      ["early", "late"],
    );
  });
});

describe("diagnosis", () => {
  it("own tests green, hidden tests red", () => {
    const run = first(
      file(
        [{ type: "tests_passed" }],
        pair([{ type: "verification", t: 1, passed: true }, { type: "claim", t: 2 }], { testsPassed: false }),
      ),
    );
    assert.equal(run.diagnosis?.category, "verification");
    assert.equal(run.diagnosis?.summary, "The agent's own tests went green, but the independent tests failed.");
  });

  it("finished after a red test run", () => {
    const run = first(
      file(
        [{ type: "tests_passed" }],
        pair([{ type: "verification", t: 1, passed: false }, { type: "claim", t: 2 }], { testsPassed: false }),
      ),
    );
    assert.equal(run.diagnosis?.summary, "The agent finished after a red test run.");
    assert.equal(run.diagnosis?.evidenceIds.length, 2);
  });

  it("identical calls repeating", () => {
    const call = { type: "tool_call" as const, tool: "search", args: { q: "same" } };
    const run = first(
      file(
        [{ type: "answer_includes", text: "42" }],
        pair([{ ...call, t: 1 }, { ...call, t: 2 }, { ...call, t: 3 }], { answer: "no idea" }),
      ),
    );
    assert.equal(run.diagnosis?.category, "retry_loop");
    assert.equal(run.loop, true);
  });

  it("a step-limit stop is its own category, not a loop", () => {
    const run = first(
      file(
        [{ type: "tests_passed" }],
        pair([{ type: "model_call", t: 1 }, { type: "error", t: 2, errorKind: "step_limit" }], { testsPassed: false }),
      ),
    );
    assert.equal(run.diagnosis?.category, "run_limit");
    assert.equal(run.diagnosis?.summary, "The run hit its step limit.");
    assert.equal(run.loop, false);
  });

  it("a budget stop outranks everything else", () => {
    const run = first(
      file(
        [{ type: "tool_called", tool: "search" }],
        pair([
          { type: "tool_result", t: 1, tool: "search", ok: false, errorKind: "unavailable" },
          { type: "error", t: 2, errorKind: "budget" },
        ]),
      ),
    );
    assert.equal(run.diagnosis?.category, "run_limit");
  });

  it("does not blame an error the agent recovered from", () => {
    const run = first(
      file(
        [{ type: "answer_includes", text: "42" }],
        pair(
          [
            { type: "tool_result", t: 1, tool: "search", ok: false, errorKind: "unavailable" },
            { type: "tool_result", t: 2, tool: "search", ok: true },
          ],
          { answer: "no idea" },
        ),
      ),
    );
    assert.equal(run.diagnosis?.category, "insufficient_evidence");
  });
});

describe("diagnosis when a required tool was never called", () => {
  const needsSearch: GraderCheck[] = [{ type: "tool_called", tool: "search" }];

  it("blames a run-level error, not the agent, when the endpoint failed first", () => {
    const run = first(
      file(
        needsSearch,
        pair([
          { type: "run_start", t: 0 },
          { type: "error", t: 1, errorKind: "unavailable", error: "fetch failed" },
          { type: "run_end", t: 2 },
        ]),
      ),
    );
    assert.equal(run.diagnosis?.category, "sandbox_environment");
    assert.equal(run.diagnosis?.summary, "The run stopped on an error before it called search.");
    assert.equal(run.diagnosis?.evidenceIds.length, 1);
  });

  it("says timed out when the run-level error is a timeout", () => {
    const run = first(
      file(needsSearch, pair([{ type: "error", t: 1, errorKind: "timeout" }, { type: "run_end", t: 2 }])),
    );
    assert.equal(run.diagnosis?.category, "sandbox_environment");
    assert.equal(run.diagnosis?.summary, "The run timed out before it called search.");
  });

  it("names the unregistered tool the agent called instead", () => {
    const run = first(
      file(
        needsSearch,
        pair([
          { id: "c0", type: "tool_call", t: 1, tool: "web_search" },
          { parent: "c0", type: "tool_result", t: 2, ok: false, errorKind: "unknown_tool" },
          { type: "claim", t: 3 },
        ]),
      ),
    );
    assert.equal(run.diagnosis?.category, "tool_selection");
    assert.equal(run.diagnosis?.summary, "The agent called web_search, which the harness does not register.");
  });

  it("still blames the agent when nothing stopped it", () => {
    const run = first(file(needsSearch, pair([{ type: "model_call", t: 1 }, { type: "claim", t: 2 }])));
    assert.equal(run.diagnosis?.category, "tool_selection");
    assert.equal(run.diagnosis?.summary, "The run ended without calling search.");
  });
});

describe("repeats", () => {
  it("aligns explicit trial numbers so repeat k is the k-th attempt of every pair", () => {
    const runs: Run[] = ["a", "b"].flatMap((harness) =>
      [3, 7].map((trial) => ({ task: "t", harness, trial, costUsd: 0.01, events: [], outcome: { answer: "x" } })),
    );
    const experiment = load(file([{ type: "answer_includes", text: "x" }], runs));
    assert.equal(experiment.repeats, 2);
    assert.deepEqual(
      experiment.runs.map((run) => run.trial),
      [0, 1, 0, 1],
    );
  });
});

describe("validation", () => {
  const check: GraderCheck[] = [{ type: "answer_includes", text: "x" }];

  it("points at the field that is wrong", () => {
    const runs = pair([]) as Record<string, unknown>[];
    delete runs[0].events;
    assert.match(loadError(file(check, runs as Run[])), /runs\[0\]\.events/);
  });

  it("rejects unknown tasks, harnesses, and parents", () => {
    assert.match(loadError(file(check, [{ ...pair([])[0], task: "nope" }, pair([])[1]])), /no task has the id "nope"/);
    assert.match(loadError(file(check, [{ ...pair([])[0], harness: "z" }, pair([])[1]])), /no harness has the id "z"/);
    assert.match(loadError(file(check, pair([{ type: "tool_result", t: 0, parent: "ghost" }]))), /"ghost"/);
  });

  it("needs at least two harnesses", () => {
    assert.match(
      loadError(file(check, pair([]).slice(0, 1), { harnesses: [{ id: "a", name: "A" }] })),
      /at least two harnesses/,
    );
  });

  it("needs the same number of runs for every task and harness", () => {
    assert.match(loadError(file(check, pair([]).slice(0, 1))), /same number of runs/);
  });

  it("rejects two runs claiming the same trial", () => {
    const runs = [...pair([]), { ...pair([])[0], trial: 0 }];
    assert.match(loadError(file(check, runs)), /as trial 0/);
  });

  it("refuses files too large for browser storage", () => {
    const big = "x".repeat(500);
    const data = { a: big, b: big, c: big, d: big, e: big };
    const events = Array.from({ length: 2000 }, (_, t) => ({ type: "model_call" as const, t, data }));
    assert.match(loadError(file(check, pair(events))), /too large/);
  });

  it("reads files of any size when the caller lifts the limit", () => {
    const big = "x".repeat(500);
    const data = { a: big, b: big, c: big, d: big, e: big };
    const events = Array.from({ length: 2000 }, (_, t) => ({ type: "model_call" as const, t, data }));
    const result = parseRunsFile(file(check, pair(events)), NOW, { maxChars: Infinity });
    assert.ok("experiment" in result);
    assert.ok(storedChars(result.experiment) > BROWSER_STORAGE_CHARS);
  });

  it("applies a smaller limit when asked", () => {
    const result = parseRunsFile(file(check, pair([])), NOW, { maxChars: 100 });
    assert.ok("error" in result);
    assert.match(result.error, /limit 0.0001 MB/);
  });
});

describe("values the file does not report", () => {
  const check: GraderCheck[] = [{ type: "tests_passed" }];

  it("keeps file order for events without a time and marks latency not reported", () => {
    const events: Run["events"] = [
      { type: "model_call" },
      { id: "c1", type: "tool_call", tool: "bash", ok: true },
      { type: "claim" },
    ];
    const experiment = load(file(check, pair(events, { testsPassed: false })));
    const run = experiment.runs[0];
    assert.deepEqual(
      run.events.map((event) => event.type),
      ["model_call", "tool_call", "claim"],
    );
    assert.equal(run.timed, false);
    assert.equal(run.durationMs, 0);
    const column = summarize(experiment.runs, experiment.versionIds[0], "A");
    assert.equal(column.latencyReported, false);
  });

  it("still times a run that gives durationMs, or a time on every event", () => {
    const untimed: Run["events"] = [{ type: "claim" }];
    const timed: Run["events"] = [{ type: "claim", t: 1200 }];
    const runs: Run[] = [
      { task: "t", harness: "a", durationMs: 5000, events: untimed, outcome: {} },
      { task: "t", harness: "b", events: timed, outcome: {} },
    ];
    const experiment = load(file(check, runs));
    assert.deepEqual(
      experiment.runs.map((run) => [run.timed, run.durationMs]),
      [
        [true, 5000],
        [true, 1200],
      ],
    );
  });

  it("marks cost not reported when any run leaves it out", () => {
    const runs: Run[] = [
      { task: "t", harness: "a", costUsd: 0.5, events: [], outcome: {} },
      { task: "t", harness: "b", events: [], outcome: {} },
    ];
    const experiment = load(file(check, runs));
    const [a, b] = experiment.versionIds.map((id) => summarize(experiment.runs, id, id));
    assert.equal(a.costReported, true);
    assert.equal(b.costReported, false);
  });

  it("accepts more than 500 tasks and 5,000 runs", () => {
    const tasks = Array.from({ length: 2600 }, (_, i) => ({ id: `t${i}`, name: `Task ${i}`, checks: check }));
    const runs: Run[] = tasks.flatMap((task) => [
      { task: task.id, harness: "a", events: [], outcome: { testsPassed: true } },
      { task: task.id, harness: "b", events: [], outcome: { testsPassed: false } },
    ]);
    // Past the browser's storage limit, so this is a command-line load.
    const result = parseRunsFile(file(check, runs, { tasks }), NOW, { maxChars: Infinity });
    if ("error" in result) assert.fail(result.error);
    assert.equal(result.experiment.runs.length, 5200);
  });

  it("loads 150,000 runs without overflowing the call stack", () => {
    // Past ~130,000 runs, Math.max(...trials) threw RangeError. The README allows 200,000.
    const tasks = Array.from({ length: 7500 }, (_, i) => ({ id: `t${i}`, name: `Task ${i}`, checks: check }));
    const runs: Run[] = [];
    for (let trial = 0; trial < 10; trial++) {
      for (const task of tasks) {
        runs.push({ task: task.id, harness: "a", trial, events: [], outcome: { testsPassed: true } });
        runs.push({ task: task.id, harness: "b", trial, events: [], outcome: { testsPassed: trial % 2 === 0 } });
      }
    }
    const result = parseRunsFile(file(check, runs, { tasks }), NOW, { maxChars: Infinity });
    if ("error" in result) assert.fail(result.error);
    assert.equal(result.experiment.runs.length, 150_000);
    assert.equal(result.experiment.repeats, 10);
    const column = summarize(result.experiment.runs, result.experiment.versionIds[1], "B");
    assert.equal(column.successLow, 0);
    assert.equal(column.successHigh, 1);
  });
});
