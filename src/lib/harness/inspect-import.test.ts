import assert from "node:assert/strict";
import { describe, it } from "node:test";
import zlib from "node:zlib";
import { importInspectLogs, isInspectLog, scorePassed } from "./inspect-import.ts";
import { parseRunsFile } from "./ingest.ts";
import { readInspectLog } from "../../cli/import-inspect.ts";

// The .eval fixtures are zstd-compressed, which Node reads from 22.15.
const noZstd = typeof (zlib as unknown as Record<string, unknown>).zstdDecompressSync !== "function";
const fixture = (name: string) => new URL(`../../../examples/inspect/${name}`, import.meta.url).pathname;

function sample(id: string, epoch: number, value: unknown, extra: Record<string, unknown> = {}) {
  return {
    id,
    epoch,
    scores: { match: { value } },
    model_usage: { "openai/x": { input_tokens: 10, output_tokens: 5, total_tokens: 15 } },
    total_time: 1.5,
    output: { completion: "done" },
    events: [
      { event: "model", timestamp: "2026-12-05T00:00:00Z", working_start: 0 },
      { event: "tool", id: "c1", function: "search", arguments: { q: "x" }, working_start: 0.2, working_time: 0.1, error: null },
    ],
    ...extra,
  };
}
const log = (solver: string, samples: unknown[]) => ({ eval: { task: "t", model: "openai/x", solver }, plan: { steps: [{ solver, params: {} }] }, samples });

describe("Inspect AI import", () => {
  it("reads the real .eval fixtures (zstd zip) and the result imports", { skip: noZstd }, () => {
    const logs = [readInspectLog(fixture("base.eval")), readInspectLog(fixture("candidate.eval"))];
    assert.ok(logs.every(isInspectLog));
    const result = importInspectLogs(logs);
    assert.ok(!("error" in result), "error" in result ? result.error : "");
    if ("error" in result) return;
    assert.equal(result.runs.tasks.length, 3);
    assert.equal(result.runs.runs.length, 12);
    const parsed = parseRunsFile(result.runs);
    assert.ok(!("error" in parsed), "error" in parsed ? parsed.error : "");
    if ("error" in parsed) return;
    const passed = (harness: string) =>
      parsed.experiment.runs.filter((run) => run.harnessVersionId.endsWith(`:${harness}`) && run.evaluation.passed).length;
    // Inspect's own accuracy: base 2/6, candidate 6/6.
    assert.equal(passed(result.runs.harnesses[0].id), 2);
    assert.equal(passed(result.runs.harnesses[1].id), 6);
    const tools = result.runs.runs[0].events.filter((e) => e.type === "tool_call").map((e) => e.tool);
    assert.deepEqual(tools, ["add"]);
  });

  it("maps scores: C, true and numbers at the threshold pass", () => {
    assert.equal(scorePassed("C"), true);
    assert.equal(scorePassed("I"), false);
    assert.equal(scorePassed("P"), false);
    assert.equal(scorePassed(true), true);
    assert.equal(scorePassed(0.7), false);
    assert.equal(scorePassed(0.7, 0.5), true);
    assert.equal(scorePassed(Number.NaN), false);
  });

  it("maps tool errors and limits to error kinds", () => {
    const failing = sample("a", 1, "I", {
      events: [
        { event: "tool", id: "c1", function: "search", arguments: {}, working_start: 0.1, error: { type: "timeout", message: "took too long" } },
      ],
      limit: { type: "message", limit: 50 },
    });
    const result = importInspectLogs([log("s1", [failing]), log("s2", [sample("a", 1, "C")])]);
    assert.ok(!("error" in result));
    if ("error" in result) return;
    const events = result.runs.runs[0].events;
    const toolResult = events.find((e) => e.type === "tool_result")!;
    assert.equal(toolResult.ok, false);
    assert.equal(toolResult.errorKind, "timeout");
    assert.equal(toolResult.parent, "c1");
    assert.equal(events.at(-1)!.errorKind, "step_limit");
    assert.equal(result.runs.runs[0].tokens, 15);
    assert.equal(result.runs.runs[0].durationMs, 1500);
  });

  it("drops tasks missing on a harness and cuts uneven epochs, and says so", () => {
    const a = log("s1", [sample("x", 1, "C"), sample("x", 2, "I"), sample("y", 1, "C")]);
    const b = log("s2", [sample("x", 1, "C")]);
    const result = importInspectLogs([a, b]);
    assert.ok(!("error" in result));
    if ("error" in result) return;
    assert.deepEqual(result.runs.tasks.map((t) => t.id), ["x"]);
    assert.equal(result.runs.runs.length, 2);
    assert.equal(result.dropped.length, 2);
    assert.ok(!("error" in parseRunsFile(result.runs)));
  });

  it("refuses one log, header-only logs and a missing scorer", () => {
    assert.match((importInspectLogs([log("s", [sample("x", 1, "C")])]) as { error: string }).error, /at least two/);
    assert.match((importInspectLogs([log("s", []), log("t", [])]) as { error: string }).error, /no samples/);
    const result = importInspectLogs([log("s", [sample("x", 1, "C")]), log("t", [sample("x", 1, "C")])], { scorer: "nope" });
    assert.match((result as { error: string }).error, /No sample has a "nope" score/);
  });

  it("keeps event ids unique and results pointing at a kept call", () => {
    const dup = sample("x", 1, "C", {
      events: [
        { event: "tool", id: "c1", function: "a", arguments: {}, working_start: 0 },
        { event: "tool", id: "c1", function: "b", arguments: {}, working_start: 1 },
      ],
    });
    const result = importInspectLogs([log("s", [dup]), log("t", [sample("x", 1, "C")])]);
    assert.ok(!("error" in result));
    if ("error" in result) return;
    assert.ok(!("error" in parseRunsFile(result.runs)));
    const calls = result.runs.runs[0].events.filter((e) => e.type === "tool_call").map((e) => e.id);
    assert.deepEqual(calls, ["c1", "c1-2"]);
  });
});
