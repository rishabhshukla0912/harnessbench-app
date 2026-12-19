import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { parseRunsFile, runsFileSchema } from "./ingest.ts";
import {
  buildRunsFile,
  detectTraceFormat,
  importCauseKeelArm,
  importCauseKeelTraces,
  importLangfuseArm,
  importLangfuseTraces,
  importOtelArm,
  importOtelTraces,
  importTraces,
  validateRunsFile,
} from "./trace-importers/index.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const readFixture = (rel: string) => JSON.parse(readFileSync(`${root}${rel}`, "utf8"));

describe("trace importers: CauseKeel v1", () => {
  it("converts paired CauseKeel baseline and candidate fixtures into valid harnessbench-runs v1", () => {
    const base = readFixture("examples/traces/causekeel-baseline.json");
    const cand = readFixture("examples/traces/causekeel-candidate.json");

    assert.equal(detectTraceFormat(base), "causekeel");
    const result = importCauseKeelTraces([base, cand], { name: "RAG reranker eval" });
    assert.ok(!("error" in result), "error" in result ? result.error : "");
    assert.equal(result.runs.kind, "harnessbench-runs");
    assert.equal(result.runs.version, 1);
    assert.equal(result.runs.tasks.length, 2);
    assert.equal(result.runs.harnesses.length, 2);
    assert.equal(result.runs.runs.length, 4);

    // Schema and full cross-check validation.
    assert.equal(runsFileSchema.safeParse(result.runs).success, true);
    const parsed = parseRunsFile(result.runs, undefined, { maxChars: Infinity });
    assert.ok(!("error" in parsed), "error" in parsed ? parsed.error : "");

    // Candidate passes both tasks; baseline fails FY25 Revenue Lookup.
    const byHarness = new Map<string, boolean[]>();
    for (const run of parsed.experiment.runs) {
      const h = run.harnessVersionId.split(":").pop()!;
      const list = byHarness.get(h) ?? [];
      list.push(run.evaluation.passed);
      byHarness.set(h, list);
    }
    assert.deepEqual(byHarness.get("rag-base-v1"), [false, true]);
    assert.deepEqual(byHarness.get("rag-rerank-v2"), [true, true]);
  });

  it("auto-splits a combined CauseKeel export by configName and supports regex/numeric expected checks", () => {
    const combined = [
      {
        schemaVersion: 1,
        title: "Regex task",
        query: "Return ticket id",
        answer: "Ticket TKT-4091 created.",
        expected: { kind: "regex", pattern: "TKT-\\d{4}" },
        configName: "v1",
        spans: [{ id: "s1", type: "llm", startMs: 0, durationMs: 100, status: "ok", tokensIn: 50, tokensOut: 10 }],
      },
      {
        schemaVersion: 1,
        title: "Regex task",
        query: "Return ticket id",
        answer: "No ticket created.",
        expected: { kind: "regex", pattern: "TKT-\\d{4}" },
        configName: "v2",
        spans: [{ id: "s2", type: "llm", startMs: 0, durationMs: 110, status: "ok", tokensIn: 55, tokensOut: 8 }],
      },
      {
        schemaVersion: 1,
        title: "Numeric task",
        query: "Compute tax",
        answer: "Total tax is $42.50.",
        expected: { kind: "numeric", value: 42.5, tolerance: 0.1, unit: "usd" },
        configName: "v1",
        spans: [{ id: "s3", type: "tool", toolName: "calc", startMs: 0, durationMs: 50, status: "ok" }],
      },
      {
        schemaVersion: 1,
        title: "Numeric task",
        query: "Compute tax",
        answer: "Total tax is $50.00.",
        expected: { kind: "numeric", value: 42.5, tolerance: 0.1, unit: "usd" },
        configName: "v2",
        spans: [{ id: "s4", type: "tool", toolName: "calc", startMs: 0, durationMs: 60, status: "error", note: "Request timed out" }],
      },
    ];

    const res = importTraces([combined]);
    assert.ok(!("error" in res), "error" in res ? res.error : "");
    assert.equal(res.runs.harnesses.length, 2);
    assert.equal(res.runs.tasks.length, 2);
    const v2CalcRun = res.runs.runs.find((r) => r.harness === "v2" && r.task === "numeric-task");
    assert.ok(v2CalcRun);
    assert.equal(v2CalcRun.outcome?.scores?.expected_numeric, false);
    const errEvent = v2CalcRun.events.find((e) => e.type === "tool_result");
    assert.equal(errEvent?.errorKind, "timeout");
  });

  it("supports single-arm conversion and pairing via buildRunsFile", () => {
    const base = readFixture("examples/traces/causekeel-baseline.json");
    const cand = readFixture("examples/traces/causekeel-candidate.json");
    const armA = importCauseKeelArm(base, { harnessName: "Base Arm" });
    const armB = importCauseKeelArm(cand, { harnessName: "Candidate Arm" });
    assert.ok(!("error" in armA) && !("error" in armB));

    const paired = buildRunsFile([armA, armB], { name: "Manual pair" });
    assert.ok(!("error" in paired), "error" in paired ? paired.error : "");
    assert.equal(validateRunsFile(paired.runs).ok, true);
  });

  it("rejects malformed CauseKeel input and single-arm runs files", () => {
    const bad = importCauseKeelTraces([{ foo: "bar" }]);
    assert.ok("error" in bad);

    const singleArm = importCauseKeelTraces([readFixture("examples/traces/causekeel-baseline.json")]);
    assert.ok("error" in singleArm);
    assert.match(singleArm.error, /at least two harnesses/i);
  });
});

describe("trace importers: Langfuse", () => {
  it("converts a combined Langfuse export into valid harnessbench-runs v1", () => {
    const lf = readFixture("examples/traces/langfuse-export.json");
    assert.equal(detectTraceFormat(lf), "langfuse");

    const res = importTraces([lf]);
    assert.ok(!("error" in res), "error" in res ? res.error : "");
    assert.equal(res.runs.harnesses.map((h) => h.id).join(","), "prompt-v1,prompt-v2");
    assert.equal(res.runs.tasks.length, 1);

    const parsed = parseRunsFile(res.runs, undefined, { maxChars: Infinity });
    assert.ok(!("error" in parsed), "error" in parsed ? parsed.error : "");

    const v1Run = res.runs.runs.find((r) => r.harness === "prompt-v1")!;
    assert.equal(v1Run.outcome?.scores?.accuracy, false);
    assert.equal(v1Run.durationMs, 1400);
    assert.equal(v1Run.tokens, 465);
    const toolRes = v1Run.events.find((e) => e.type === "tool_result");
    assert.equal(toolRes?.tool, "lookup_invoice");
    assert.equal(toolRes?.errorKind, "timeout");
  });

  it("supports split { traces, observations, scores } exports and drops unmatched tasks", () => {
    const arm1 = importLangfuseArm(
      {
        traces: [
          { id: "t1", name: "shared-task", output: "ok", release: "a" },
          { id: "t2", name: "only-in-a", output: "ok", release: "a" },
        ],
        observations: [{ id: "o1", traceId: "t1", type: "GENERATION", model: "gpt-4o", usage: { totalTokens: 100 } }],
        scores: [{ traceId: "t1", name: "quality", value: 0.9 }],
      },
      { passThreshold: 0.8 },
    );
    const arm2 = importLangfuseArm(
      {
        traces: [{ id: "t3", name: "shared-task", output: "ok", release: "b" }],
        scores: [{ traceId: "t3", name: "quality", value: 0.5 }],
      },
      { passThreshold: 0.8 },
    );
    assert.ok(!("error" in arm1) && !("error" in arm2));

    const res = buildRunsFile([arm1, arm2]);
    assert.ok(!("error" in res), "error" in res ? res.error : "");
    assert.equal(res.runs.tasks.length, 1);
    assert.equal(res.dropped.length, 1);
    assert.match(res.dropped[0], /only-in-a/);
  });

  it("rejects empty or invalid Langfuse exports", () => {
    assert.ok("error" in importLangfuseTraces([[]]));
    assert.ok("error" in importLangfuseTraces([{ data: [] }]));
    assert.ok("error" in importLangfuseTraces([{ notATrace: true }]));
  });
});

describe("trace importers: OpenTelemetry OTLP/JSON", () => {
  it("converts OTLP resourceSpans export into valid harnessbench-runs v1", () => {
    const otel = readFixture("examples/traces/otel-export.json");
    assert.equal(detectTraceFormat(otel), "otel");

    const res = importOtelTraces([otel]);
    assert.ok(!("error" in res), "error" in res ? res.error : "");
    assert.equal(res.runs.harnesses.map((h) => h.id).join(","), "agent-v1,agent-v2");
    assert.equal(res.runs.tasks[0].id, "order-status");

    const parsed = parseRunsFile(res.runs, undefined, { maxChars: Infinity });
    assert.ok(!("error" in parsed), "error" in parsed ? parsed.error : "");

    const v1 = res.runs.runs.find((r) => r.harness === "agent-v1")!;
    const v2 = res.runs.runs.find((r) => r.harness === "agent-v2")!;
    assert.equal(v1.outcome?.scores?.eval, false);
    assert.equal(v2.outcome?.scores?.eval, true);
    assert.equal(v1.tokens, 352);
    assert.equal(v1.durationMs, 1200);
    assert.equal(v1.events.find((e) => e.type === "tool_result")?.errorKind, "unavailable");
  });

  it("supports flat span arrays with plain attribute maps and rejects empty span exports", () => {
    const baseArm = importOtelArm(
      [
        {
          traceId: "tr-a",
          spanId: "sp-1",
          name: "classify",
          startTimeUnixNano: "1766055600000000000",
          endTimeUnixNano: "1766055600500000000",
          status: { code: "OK" },
          attributes: { "task.id": "classify-1", "llm.model_name": "gpt-4o", "eval.passed": true },
        },
      ],
      { harnessName: "flat-base" },
    );
    const candArm = importOtelArm(
      [
        {
          traceId: "tr-b",
          spanId: "sp-2",
          name: "classify",
          startTimeUnixNano: "1766055601000000000",
          endTimeUnixNano: "1766055601400000000",
          status: { code: "ERROR", message: "invalid args in tool" },
          attributes: { "task.id": "classify-1", "tool.name": "router", "eval.passed": false },
        },
      ],
      { harnessName: "flat-cand" },
    );
    assert.ok(!("error" in baseArm) && !("error" in candArm));
    const paired = buildRunsFile([baseArm, candArm]);
    assert.ok(!("error" in paired), "error" in paired ? paired.error : "");
    assert.equal(validateRunsFile(paired.runs).ok, true);

    assert.ok("error" in importOtelTraces([{ resourceSpans: [] }]));
  });
});
