import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { parseRunsFile, type RunsFile } from "../harness/ingest.ts";
import type { Experiment } from "../harness/types.ts";
import {
  createRecorder,
  errorKindOf,
  mergeRunsFiles,
  ToolError,
  type Attempt,
  type RecordedFile,
  type RecorderCheck,
  type RecorderOptions,
  type RunRecorder,
} from "./recorder.ts";

/** Type-level: the recorder's own types must stay assignable to the importer's. */
const asRunsFile = (file: RecordedFile): RunsFile => file;

function imported(file: RecordedFile): Experiment {
  // Through JSON, the way a file on disk arrives.
  const parsed = parseRunsFile(JSON.parse(JSON.stringify(asRunsFile(file))), undefined, { maxChars: Infinity });
  if ("error" in parsed) assert.fail(parsed.error);
  return parsed.experiment;
}

function setup(checks: RecorderCheck[] = [{ type: "answer_includes", text: "ok" }], options: Partial<RecorderOptions> = {}) {
  return createRecorder({
    name: "Test",
    tasks: [{ id: "t", name: "Task", checks }],
    harnesses: [
      { id: "a", name: "A", config: { retries: 0 } },
      { id: "b", name: "B", config: { retries: 1 } },
    ],
    ...options,
  });
}

/** Record one attempt on A, a passing-or-not dummy on B, and import both. Returns A's run. */
async function importOne<T>(checks: RecorderCheck[], attempt: Pick<Attempt<T>, "agent" | "grade">) {
  const recorder = setup(checks);
  await recorder.run({ task: "t", harness: "a", ...attempt });
  await recorder.run({ task: "t", harness: "b", agent: () => "ok" });
  return imported(recorder.runsFile()).runs[0];
}

describe("recorder: tools", () => {
  it("records a call and its result, and the importer counts the tool as called", async () => {
    const run = await importOne([{ type: "tool_called", tool: "search" }], {
      agent: (r) => r.tool("search", { q: "x" }, async () => "found"),
    });
    assert.equal(run.status, "passed");
    assert.deepEqual(run.events.map((event) => event.type), ["run_start", "tool_call", "tool_result", "run_end"]);
  });

  it("rethrows the tool's own error and records the kind it states", async () => {
    const boom = new ToolError("503", "unavailable");
    const run = await importOne([{ type: "tool_called", tool: "search" }], {
      agent: async (r) => {
        await assert.rejects(r.tool("search", {}, () => Promise.reject(boom)), (error) => error === boom);
        return "gave up";
      },
    });
    assert.equal(run.status, "failed");
    assert.equal(run.diagnosis?.category, "sandbox_environment");
    assert.equal(run.events.filter((event) => event.type === "error").length, 0);
  });

  it("does not name a cause for an error that does not state one", async () => {
    const run = await importOne([{ type: "tool_called", tool: "search" }], {
      agent: async (r) => {
        await r.tool("search", {}, () => Promise.reject(new Error("request timeout maybe"))).catch(() => {});
      },
    });
    assert.equal(run.diagnosis?.category, "insufficient_evidence");
  });

  it("reads failures from tools that return them", async () => {
    const run = await importOne([{ type: "tool_called", tool: "mcp" }], {
      agent: (r) =>
        r.tool("mcp", {}, () => ({ isError: true, text: "bad path" }), (result) =>
          result.isError ? { error: result.text, errorKind: "invalid_args" } : null,
        ),
    });
    assert.equal(run.diagnosis?.category, "tool_argument");
  });

  it("records unknown tools in two steps, and only the first report counts", async () => {
    const run = await importOne([{ type: "answer_includes", text: "ok" }], {
      agent: (r) => {
        const call = r.toolCall("nope");
        call.fail("no such tool", "unknown_tool");
        call.ok();
        return "bad";
      },
    });
    assert.equal(run.diagnosis?.category, "tool_selection");
    assert.equal(run.events.filter((event) => event.type === "tool_result").length, 1);
  });

  it("copies arguments when the call is made and survives ones JSON cannot hold", async () => {
    const recorder = setup();
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    const { events } = await recorder.run({
      task: "t",
      harness: "a",
      agent: async (r) => {
        const args = { path: "one" };
        await r.tool("read", args, () => 1);
        args.path = "two";
        await r.tool("read", cyclic, () => 1);
        await r.tool("read", 10n, () => 1);
      },
    });
    const args = events.filter((event) => event.type === "tool_call").map((event) => event.args);
    assert.deepEqual(args, [{ path: "one" }, "[object Object]", "10"]);
  });
});

describe("recorder: how a run ends", () => {
  it("keeps an attempt whose agent threw, and still grades the environment", async () => {
    const seen: unknown[] = [];
    const crash = Object.assign(new Error("fetch failed"), { cause: { code: "ECONNREFUSED" } });
    const run = await importOne([{ type: "tests_passed" }], {
      agent: () => {
        throw crash;
      },
      grade: ({ result, error }) => {
        seen.push(result, error);
        return { testsPassed: false };
      },
    });
    assert.deepEqual(seen, [undefined, crash]);
    assert.equal(run.status, "failed");
    assert.equal(run.diagnosis?.category, "sandbox_environment");
  });

  it("does not turn a broken grader into a failed run", async () => {
    const recorder = setup();
    const grade = () => {
      throw new Error("grader broke");
    };
    await assert.rejects(recorder.run({ task: "t", harness: "a", agent: () => "ok", grade }), /grader broke/);
    assert.equal(recorder.runsFile({ partial: true }).runs.length, 0);
    // The attempt can be made again under the same number.
    assert.equal((await recorder.run({ task: "t", harness: "a", agent: () => "ok" })).trial, 0);
  });

  it("diagnoses finishing after red tests, and a step limit", async () => {
    const red = await importOne([{ type: "tests_passed" }], {
      agent: (r) => {
        r.verification(false);
        r.claim();
      },
      grade: () => ({ testsPassed: false }),
    });
    assert.equal(red.diagnosis?.summary, "The agent finished after a red test run.");
    const limit = await importOne([{ type: "answer_includes", text: "ok" }], { agent: (r) => r.error("20 turns", "step_limit") });
    assert.equal(limit.diagnosis?.category, "run_limit");
  });

  it("ignores events from work the agent left running", async () => {
    const recorder = setup();
    let late: RunRecorder | undefined;
    const run = await recorder.run({
      task: "t",
      harness: "a",
      agent: (r) => {
        late = r;
        return "ok";
      },
    });
    late?.claim();
    assert.equal(run.events.at(-1)?.type, "run_end");
  });

  it("does not count grading time", async () => {
    let clock = 1000;
    const recorder = setup(undefined, { now: () => clock });
    const run = await recorder.run({
      task: "t",
      harness: "a",
      agent: () => {
        clock += 50;
      },
      grade: () => {
        clock += 9000;
        return {};
      },
    });
    assert.equal(run.durationMs, 50);
  });

  it("stays inside the importer's limits", async () => {
    const run = await importOne([{ type: "answer_includes", text: "x" }], {
      agent: (r) => {
        r.error("e".repeat(5000));
        for (let i = 0; i < 10_050; i++) r.state("s".repeat(400));
        return "x".repeat(30_000);
      },
    });
    assert.equal(run.events.length, 10_000);
    assert.match(run.events.at(-2)!.title, /^\d+ later events were not recorded$/);
  });
});

describe("recorder: tokens and cost", () => {
  const totals = async (agent: (r: RunRecorder) => void) => {
    const { tokens, costUsd } = await setup().run({ task: "t", harness: "a", agent });
    return { tokens, costUsd };
  };

  it("adds up model calls", async () => {
    const got = await totals((r) => {
      r.modelCall({ promptTokens: 10, completionTokens: 5, costUsd: 0.25 });
      r.modelCall({ tokens: 20, costUsd: 0.5 });
    });
    assert.deepEqual(got, { tokens: 35, costUsd: 0.75 });
  });

  it("leaves a total out when any call did not report it, instead of a partial sum", async () => {
    const got = await totals((r) => {
      r.modelCall({ tokens: 20, costUsd: 0.5 });
      r.modelCall({ promptTokens: 10, costUsd: Number.NaN });
    });
    assert.deepEqual(got, { tokens: undefined, costUsd: undefined });
    assert.deepEqual(await totals(() => {}), { tokens: undefined, costUsd: undefined });
  });
});

describe("recorder: the file", () => {
  it("numbers concurrent attempts and keeps the order they started in", async () => {
    const recorder = setup();
    const wait = (ms: number) => new Promise<string>((done) => setTimeout(() => done("ok"), ms));
    await Promise.all([
      recorder.run({ task: "t", harness: "a", agent: () => wait(20) }),
      recorder.run({ task: "t", harness: "a", agent: () => wait(1) }),
      recorder.run({ task: "t", harness: "b", agent: () => wait(5) }),
      recorder.run({ task: "t", harness: "b", agent: () => wait(1) }),
    ]);
    const file = recorder.runsFile();
    assert.deepEqual(file.runs.map((run) => `${run.harness}${run.trial}`), ["a0", "a1", "b0", "b1"]);
    assert.equal(imported(file).repeats, 2);
  });

  it("refuses unknown ids and repeated trials before the agent starts", async () => {
    const recorder = setup();
    const agent = () => assert.fail("the agent ran");
    await assert.rejects(recorder.run({ task: "x", harness: "a", agent }), /No task/);
    await assert.rejects(recorder.run({ task: "t", harness: "x", agent }), /No harness/);
    await assert.rejects(recorder.run({ task: "t", harness: "a", trial: 100, agent }), /0 to 99/);
    await recorder.run({ task: "t", harness: "a", trial: 0, agent: () => "ok" });
    await assert.rejects(recorder.run({ task: "t", harness: "a", trial: 0, agent }), /already has trial 0/);
  });

  it("refuses a file that would not import, unless asked for a partial one", async () => {
    const recorder = setup();
    assert.throws(() => recorder.runsFile(), /0 of 1 runs/);
    await recorder.run({ task: "t", harness: "a", agent: () => "ok" });
    assert.throws(() => recorder.runsFile(), /harness "b"/);
    assert.equal(recorder.runsFile({ partial: true }).runs.length, 1);
  });

  it("joins harnesses recorded separately, and refuses different checks", async () => {
    const one = async (id: string, text = "ok") => {
      const recorder = setup([{ type: "answer_includes", text }], { harnesses: [{ id, name: id }] });
      await recorder.run({ task: "t", harness: id, agent: () => "ok" });
      return recorder.runsFile({ partial: true });
    };
    const base = await one("base");
    assert.deepEqual(imported(mergeRunsFiles([base, await one("next")])).harnesses?.map((harness) => harness.name), ["base", "next"]);
    assert.throws(() => mergeRunsFiles([base, base]), /used twice/);
    const other = await one("next", "different");
    assert.throws(() => mergeRunsFiles([base, other]), /same tasks and checks/);
  });

  it("reads error kinds from names, codes and statuses, never from message text", () => {
    assert.equal(errorKindOf(new DOMException("x", "TimeoutError")), "timeout");
    assert.equal(errorKindOf({ status: 429 }), "unavailable");
    assert.equal(errorKindOf({ statusCode: 504 }), "timeout");
    assert.equal(errorKindOf({ status: 404 }), undefined);
    assert.equal(errorKindOf(new Error("timeout")), undefined);
    assert.equal(errorKindOf(undefined), undefined);
  });

  it("has no imports, so it can be copied on its own", () => {
    const source = readFileSync(new URL("./recorder.ts", import.meta.url), "utf8");
    assert.doesNotMatch(source, /^\s*(import|export)\b.*\bfrom\b/m);
  });

  it("runs the example, and the retry harness recovers", () => {
    const example = fileURLToPath(new URL("../../../examples/record-own-agent.ts", import.meta.url));
    const out = execFileSync(process.execPath, ["--experimental-strip-types", "--no-warnings", example], { encoding: "utf8" });
    const { runs } = imported(JSON.parse(out));
    assert.deepEqual(runs.map((run) => run.status), ["failed", "passed", "passed", "passed"]);
    assert.equal(runs[0].diagnosis?.category, "sandbox_environment");
  });
});
