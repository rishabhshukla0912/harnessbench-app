import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const cli = fileURLToPath(new URL("./report.ts", import.meta.url));

function run(args: string[]) {
  const result = spawnSync(
    process.execPath,
    ["--experimental-strip-types", "--no-warnings", cli, ...args],
    {
      cwd: root,
      encoding: "utf8",
    },
  );
  return { code: result.status, out: result.stdout, err: result.stderr };
}

describe("harnessbench-report CLI", () => {
  it("prints the full Markdown report for a runs file", () => {
    const { code, out, err } = run(["examples/sample-runs.json"]);
    assert.equal(code, 0, err);
    for (const heading of [
      "## Is the difference real?",
      "## Adapter metrics",
      "## What changed",
      "## Failure causes",
    ]) {
      assert.ok(out.includes(heading), heading);
    }
  });

  it("prints JSON and honors --baseline", () => {
    const { code, out } = run([
      "examples/sample-runs.json",
      "--format",
      "json",
      "--baseline",
      "test-and-repair",
    ]);
    assert.equal(code, 0);
    const report = JSON.parse(out);
    assert.equal(report.kind, "harnessbench-report");
    assert.equal(report.baseline, "test-and-repair");
    assert.equal(report.flippedTasks[0].candidate, "Generate only");
  });

  it("rejects an unknown baseline and a file that is not a runs file", () => {
    const bad = run(["examples/sample-runs.json", "--baseline", "nope"]);
    assert.equal(bad.code, 2);
    assert.match(bad.err, /no harness with id "nope"/);
    const input = run(["examples/verdict-input.json"]);
    assert.equal(input.code, 2);
    assert.match(input.err, /expected a runs file/);
  });

  it("reads a runs file larger than the browser's storage limit", () => {
    const big = "x".repeat(500);
    const data = { a: big, b: big, c: big, d: big, e: big };
    const events = Array.from({ length: 2000 }, (_, t) => ({ type: "model_call", t, data }));
    const runs = {
      kind: "harnessbench-runs",
      version: 1,
      name: "Large",
      tasks: [{ id: "t", name: "Task", checks: [{ type: "tests_passed" }] }],
      harnesses: [
        { id: "a", name: "A" },
        { id: "b", name: "B" },
      ],
      runs: [
        { task: "t", harness: "a", events, outcome: { testsPassed: false } },
        { task: "t", harness: "b", events, outcome: { testsPassed: true } },
      ],
    };
    const path = join(mkdtempSync(join(tmpdir(), "hb-report-")), "large.json");
    writeFileSync(path, JSON.stringify(runs));
    const { code, err } = run([path, "--format", "json"]);
    assert.equal(code, 0, err);
  });
});
