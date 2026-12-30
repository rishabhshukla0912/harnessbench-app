import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { apiKeyFor, isLoopback, keyProblem } from "./record.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const cli = fileURLToPath(new URL("./record.ts", import.meta.url));

function run(args: string[], env: NodeJS.ProcessEnv = {}) {
  return new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
    const child = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", cli, ...args], {
      cwd: root,
      env: { ...process.env, HARNESSBENCH_API_KEY: "", OPENAI_API_KEY: "", ...env },
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    child.on("close", (code) => resolve({ code, out, err }));
  });
}

describe("harnessbench-record CLI", () => {
  it("records against a local OpenAI-compatible server and writes a runs file that imports", async () => {
    const auth: (string | undefined)[] = [];
    const server = createServer((req, res) => {
      let data = "";
      req.on("data", (chunk) => (data += chunk));
      req.on("end", () => {
        auth.push(req.headers.authorization);
        const body = JSON.parse(data);
        const last = body.messages[body.messages.length - 1];
        const message =
          body.model === "good" && last.role === "user"
            ? { content: null, tool_calls: [{ id: "t", function: { name: body.tools[0].function.name, arguments: "{\"city\":\"Lisbon\"}" } }] }
            : { content: body.model === "good" ? "18 °C" : "about 25 degrees" };
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ choices: [{ message }], usage: { prompt_tokens: 5, completion_tokens: 2 } }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
    const dir = mkdtempSync(join(tmpdir(), "hb-record-"));
    const specFile = join(dir, "spec.json");
    const outFile = join(dir, "runs.json");
    const example = JSON.parse(readFileSync(join(root, "examples/record-spec.json"), "utf8"));
    writeFileSync(
      specFile,
      JSON.stringify({
        ...example,
        harnesses: [
          { id: "base", endpoint, model: "bad" },
          { id: "adapter", endpoint, model: "good", apiKeyEnv: "ADAPTER_KEY" },
        ],
      }),
    );
    try {
      const result = await run([specFile, "--task", "wx-lisbon", "-k", "2", "--out", outFile], { ADAPTER_KEY: "sk-adapter" });
      assert.equal(result.code, 0, result.err);
      assert.match(result.err, /wrote .*runs\.json \(4 runs\)/);
      const runs = JSON.parse(readFileSync(outFile, "utf8"));
      assert.equal(runs.kind, "harnessbench-runs");
      assert.deepEqual(runs.tasks.map((task: { id: string }) => task.id), ["wx-lisbon"]);
      assert.equal(readFileSync(outFile, "utf8").includes("sk-adapter"), false);
      assert.ok(auth.includes("Bearer sk-adapter") && auth.includes(undefined));
    } finally {
      server.close();
    }
  });

  it("still writes the file but warns and exits 1 when an endpoint never answers", async () => {
    const server = createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        res.statusCode = 500;
        res.end("upstream down");
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
    const dir = mkdtempSync(join(tmpdir(), "hb-record-"));
    const specFile = join(dir, "spec.json");
    const outFile = join(dir, "runs.json");
    const example = JSON.parse(readFileSync(join(root, "examples/record-spec.json"), "utf8"));
    writeFileSync(
      specFile,
      JSON.stringify({
        ...example,
        harnesses: [
          { id: "base", endpoint, model: "m" },
          { id: "adapter", endpoint, model: "m" },
        ],
      }),
    );
    try {
      const result = await run([specFile, "--task", "wx-lisbon", "-k", "1", "--out", outFile, "-q"]);
      assert.equal(result.code, 1, result.err);
      assert.match(result.err, /warning: 1 of 1 runs on harness "base" never got an answer from its endpoint/);
      assert.match(result.err, /warning: 1 of 1 runs on harness "adapter"/);
      const runs = JSON.parse(readFileSync(outFile, "utf8"));
      assert.equal(runs.runs.length, 2);
    } finally {
      server.close();
    }
  });

  it("exits 2 on a bad spec or an unknown task", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hb-record-"));
    const specFile = join(dir, "spec.json");
    writeFileSync(specFile, JSON.stringify({ kind: "harnessbench-record", name: "x", harnesses: [], tasks: [] }));
    assert.equal((await run([specFile])).code, 2);
    const unknown = await run([join(root, "examples/record-spec.json"), "--task", "nope"]);
    assert.equal(unknown.code, 2);
    assert.match(unknown.err, /no task with id "nope"/);
  });

  it("reads the key from apiKeyEnv, else HARNESSBENCH_API_KEY, else OPENAI_API_KEY for OpenAI only", () => {
    const h = { id: "h", endpoint: "http://localhost:11434/v1", model: "m", temperature: 0, maxRounds: 6 };
    const openai = { ...h, endpoint: "https://api.openai.com/v1" };
    assert.equal(apiKeyFor({ ...h, apiKeyEnv: "MINE" }, { MINE: "a", OPENAI_API_KEY: "b" }), "a");
    assert.equal(apiKeyFor({ ...h, apiKeyEnv: "MINE" }, { OPENAI_API_KEY: "b" }), undefined);
    assert.equal(apiKeyFor(h, { HARNESSBENCH_API_KEY: "c", OPENAI_API_KEY: "b" }), "c");
    assert.equal(apiKeyFor(openai, { OPENAI_API_KEY: "b" }), "b");
    // The OpenAI key never goes to another server, local or not.
    assert.equal(apiKeyFor(h, { OPENAI_API_KEY: "b" }), undefined);
    assert.equal(apiKeyFor({ ...h, endpoint: "https://llm.example.com/v1" }, { OPENAI_API_KEY: "b" }), undefined);
    assert.equal(apiKeyFor({ ...h, endpoint: "http://api.openai.com/v1" }, { OPENAI_API_KEY: "b" }), undefined);
    assert.equal(apiKeyFor({ ...h, endpoint: "https://api.openai.com.evil.test/v1" }, { OPENAI_API_KEY: "b" }), undefined);
  });

  it("sends a key over plain http only to this machine", () => {
    const h = { id: "h", endpoint: "http://10.0.0.5:8000/v1", model: "m", temperature: 0, maxRounds: 6 };
    assert.match(keyProblem(h, { HARNESSBENCH_API_KEY: "c" }) ?? "", /plain http to 10\.0\.0\.5:8000/);
    assert.equal(keyProblem(h, {}), null);
    assert.equal(keyProblem({ ...h, endpoint: "https://10.0.0.5:8000/v1" }, { HARNESSBENCH_API_KEY: "c" }), null);
    for (const host of ["localhost", "127.0.0.1", "127.1.2.3", "[::1]", "box.localhost"]) {
      assert.equal(keyProblem({ ...h, endpoint: `http://${host}:8000/v1` }, { HARNESSBENCH_API_KEY: "c" }), null, host);
    }
    assert.equal(isLoopback("127.0.0.1.example.com"), false);
    assert.equal(isLoopback("localhost.example.com"), false);
  });

  it("exits 2 before any request when a key would go over plain http to another host", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hb-record-"));
    const specFile = join(dir, "spec.json");
    const spec = JSON.parse(readFileSync(join(root, "examples/record-spec.json"), "utf8"));
    spec.harnesses[0].endpoint = "http://192.0.2.10:8000/v1";
    writeFileSync(specFile, JSON.stringify(spec));
    const result = await run([specFile, "--trials", "1"], { HARNESSBENCH_API_KEY: "secret" });
    assert.equal(result.code, 2);
    assert.match(result.err, /would send an API key over plain http to 192\.0\.2\.10:8000/);
    assert.equal(result.err.includes("secret"), false);
  });
});
