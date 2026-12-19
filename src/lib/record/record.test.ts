import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it } from "node:test";
import { adapterMetrics } from "../harness/adapter-metrics.ts";
import { parseRunsFile } from "../harness/ingest.ts";
import { chatCompletion, chatCompletionsUrl, type ChatTurn } from "./chat.ts";
import { endpointFailures, parseRecordSpec, record, recordRun, type CompleteFn, type RecordSpec } from "./record.ts";

const example = JSON.parse(readFileSync(new URL("../../../examples/record-spec.json", import.meta.url), "utf8"));

function spec(): RecordSpec {
  const parsed = parseRecordSpec(example);
  if ("error" in parsed) assert.fail(parsed.error);
  return parsed.spec;
}

const turn = (content: string | null, toolCalls: ChatTurn["toolCalls"] = [], tokens = 10): ChatTurn => ({
  content,
  toolCalls,
  promptTokens: tokens,
  completionTokens: tokens,
  latencyMs: 1,
});

/** A scripted model: replies in order, one per turn. */
function scripted(...replies: ChatTurn[]): CompleteFn {
  let i = 0;
  return async () => replies[Math.min(i++, replies.length - 1)];
}

const call = (name: string, args: unknown, id = "x") => ({ id, name, arguments: JSON.stringify(args) });

describe("record spec", () => {
  it("parses the example and accepts keel's single-tool, title form", () => {
    const s = spec();
    assert.equal(s.tasks.length, 3);
    assert.equal(s.harnesses[0].maxRounds, 6);
    const keel = parseRecordSpec({
      ...example,
      tasks: [{ id: "k", title: "Keel task", prompt: "p", expect: "e", tool: { name: "t", description: "d", args: { a: "x" }, result: "r" } }],
    });
    if ("error" in keel) assert.fail(keel.error);
    assert.equal(keel.spec.tasks[0].name, "Keel task");
    assert.deepEqual(keel.spec.tasks[0].tools.map((tool) => tool.name), ["t"]);
  });

  it("rejects duplicate ids, one harness, and bad endpoints", () => {
    assert.match(String((parseRecordSpec({ ...example, tasks: [example.tasks[0], example.tasks[0]] }) as { error: string }).error), /used twice/);
    assert.ok("error" in parseRecordSpec({ ...example, harnesses: [example.harnesses[0]] }));
    const bad = { ...example, harnesses: [example.harnesses[0], { ...example.harnesses[1], endpoint: "file:///etc/passwd" }] };
    assert.match(String((parseRecordSpec(bad) as { error: string }).error), /http and https/);
    const creds = { ...example, harnesses: [example.harnesses[0], { ...example.harnesses[1], endpoint: "https://u:p@api.example.com/v1" }] };
    assert.match(String((parseRecordSpec(creds) as { error: string }).error), /environment variable/);
  });

  it("normalizes endpoints to /chat/completions", () => {
    assert.equal(chatCompletionsUrl("http://localhost:11434/v1/"), "http://localhost:11434/v1/chat/completions");
    assert.equal(chatCompletionsUrl("http://localhost:8000/v1/chat/completions"), "http://localhost:8000/v1/chat/completions");
  });
});

describe("recordRun", () => {
  const [lisbon, , docs] = spec().tasks;
  const harness = spec().harnesses[0];

  it("records a grounded tool call and a passing answer", async () => {
    const run = await recordRun(lisbon, harness, scripted(turn(null, [call("get_weather", { city: "Lisbon" })]), turn("18 °C")), 0);
    assert.deepEqual(
      run.events.map((event) => event.type),
      ["run_start", "model_call", "tool_call", "tool_result", "model_call", "claim", "run_end"],
    );
    assert.equal(run.outcome?.answer, "18 °C");
    assert.equal(run.outcome?.hallucinated, false);
    assert.equal(run.tokens, 40);
  });

  it("marks an unknown tool, missing args, and an ungrounded answer on a grounding task", async () => {
    const run = await recordRun(
      lisbon,
      harness,
      scripted(turn(null, [call("weather_lookup", { city: "Lisbon" }, "a"), call("get_weather", {}, "b")]), turn("25 °C")),
      0,
    );
    const results = run.events.filter((event) => event.type === "tool_result");
    assert.deepEqual(results.map((event) => event.errorKind), ["unknown_tool", "invalid_args"]);
    assert.equal(run.outcome?.hallucinated, true);
  });

  it("fails the first call when failFirst is set, so a retry is a recovery", async () => {
    const run = await recordRun(
      docs,
      harness,
      scripted(turn(null, [call("search_docs", { query: "refund" })]), turn(null, [call("search_docs", { query: "refund" })]), turn("30 days")),
      0,
    );
    const results = run.events.filter((event) => event.type === "tool_result");
    assert.deepEqual(results.map((event) => [event.ok, event.errorKind]), [
      [false, "unavailable"],
      [true, undefined],
    ]);
  });

  it("records an endpoint failure and the step limit as errors, and leaves tokens out without usage", async () => {
    const down = await recordRun(lisbon, harness, async () => Promise.reject(new Error("Could not reach it.")), 0);
    assert.deepEqual(down.events.map((event) => event.errorKind).filter(Boolean), ["unavailable"]);
    assert.equal(down.outcome?.answer, undefined);
    const looping = await recordRun(lisbon, { ...harness, maxRounds: 2 }, scripted(turn(null, [call("get_weather", { city: "x" })], 0)), 0);
    assert.ok(looping.events.some((event) => event.errorKind === "step_limit"));
    assert.equal(looping.tokens, undefined);
  });
});

describe("record", () => {
  it("writes a runs file that imports, with keel's metrics on it", async () => {
    const good: CompleteFn = async ({ messages, tools }) => {
      const last = messages[messages.length - 1];
      if (last.role === "user") {
        const tool = tools[0];
        const args = Object.fromEntries(tool.parameters.required.map((key) => [key, "v"]));
        return turn(null, [call(tool.name, args)]);
      }
      if (last.role === "tool" && last.content.includes("error")) return turn(null, [call(tools[0].name, { query: "v" })]);
      const body = last.role === "tool" ? last.content : "";
      return turn(body.includes("18") ? "18 °C" : body.includes("Design review") ? "Taken: Design review" : "30 days");
    };
    const bad: CompleteFn = async () => turn("I think it is 25 degrees.");
    let progress = 0;
    const runs = await record(spec(), {
      trials: 2,
      concurrency: 3,
      complete: (harness) => (harness.id === "base" ? bad : good),
      onRun: () => (progress += 1),
      createdAt: "2026-12-05T00:00:00.000Z",
    });
    assert.equal(progress, 12);
    assert.equal(JSON.stringify(runs).includes("apiKey"), false);
    const parsed = parseRunsFile(runs, "2026-12-05T00:00:00.000Z");
    if ("error" in parsed) assert.fail(parsed.error);
    const [base, adapter] = parsed.experiment.versionIds.map((id) => adapterMetrics(parsed.experiment.runs, id));
    assert.equal(base.passAt1, 0);
    assert.equal(adapter.passAt1, 1);
    assert.deepEqual(base.hallucination, { runs: 6, hallucinated: 6, judged: 6, rate: 1 });
    assert.equal(adapter.hallucination.rate, 0);
    assert.deepEqual(adapter.recovery, { opportunities: 2, recovered: 2, rate: 1 });
  });
});

describe("endpoint failures", () => {
  it("are counted per harness and diagnosed as the environment, not the model", async () => {
    const answers: CompleteFn = async ({ messages, tools }) => {
      const last = messages[messages.length - 1];
      if (last.role === "user") {
        const tool = tools[0];
        return turn(null, [call(tool.name, Object.fromEntries(tool.parameters.required.map((key) => [key, "v"])))]);
      }
      return turn("18 °C");
    };
    const down: CompleteFn = async () => Promise.reject(new Error("Could not reach http://127.0.0.1:9/v1."));
    const runs = await record(spec(), {
      trials: 1,
      concurrency: 2,
      complete: (harness) => (harness.id === "base" ? down : answers),
      createdAt: "2026-12-05T00:00:00.000Z",
    });
    assert.deepEqual(endpointFailures(runs.runs), [
      { harness: "base", failed: 3, total: 3, firstError: "Could not reach http://127.0.0.1:9/v1." },
    ]);
    const parsed = parseRunsFile(runs, "2026-12-05T00:00:00.000Z");
    if ("error" in parsed) assert.fail(parsed.error);
    const baseRuns = parsed.experiment.runs.filter((run) => run.harnessVersionId === parsed.experiment.versionIds[0]);
    assert.equal(baseRuns.length, 3);
    for (const run of baseRuns) assert.equal(run.diagnosis?.category, "sandbox_environment", run.diagnosis?.summary);
  });
});

describe("chatCompletion against a local server", () => {
  it("sends tools and the key, and reads tool calls and usage", async () => {
    let seen: { auth?: string; body?: { model: string; tools?: unknown[] } } = {};
    const server = createServer((req, res) => {
      let data = "";
      req.on("data", (chunk) => (data += chunk));
      req.on("end", () => {
        seen = { auth: req.headers.authorization, body: JSON.parse(data) };
        res.setHeader("Content-Type", "application/json");
        res.end(
          JSON.stringify({
            choices: [{ message: { content: null, tool_calls: [{ id: "t1", function: { name: "get_weather", arguments: "{\"city\":\"Lisbon\"}" } }] } }],
            usage: { prompt_tokens: 12, completion_tokens: 3 },
          }),
        );
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    try {
      const out = await chatCompletion({
        baseUrl: `http://127.0.0.1:${port}/v1`,
        apiKey: "sk-test",
        model: "m",
        temperature: 0,
        messages: [{ role: "user", content: "hi" }],
        tools: [{ name: "get_weather", description: "d", parameters: { type: "object", properties: {}, required: [] } }],
      });
      assert.equal(seen.auth, "Bearer sk-test");
      assert.equal(seen.body?.model, "m");
      assert.equal(seen.body?.tools?.length, 1);
      assert.deepEqual(out.toolCalls, [{ id: "t1", name: "get_weather", arguments: "{\"city\":\"Lisbon\"}" }]);
      assert.equal(out.promptTokens + out.completionTokens, 15);
    } finally {
      server.close();
    }
  });

  it("does not follow redirects and reports HTTP errors", async () => {
    const server = createServer((req, res) => {
      if (req.url?.includes("redirect")) {
        res.writeHead(302, { Location: "http://169.254.169.254/" });
        res.end();
      } else {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "bad key" } }));
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const req = { model: "m", temperature: 0, messages: [], tools: [] };
    try {
      await assert.rejects(chatCompletion({ ...req, baseUrl: `http://127.0.0.1:${port}/redirect` }), /Redirects are not followed/);
      await assert.rejects(chatCompletion({ ...req, baseUrl: `http://127.0.0.1:${port}/v1` }), /401: bad key/);
    } finally {
      server.close();
    }
  });
});
