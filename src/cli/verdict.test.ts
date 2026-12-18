import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { SAMPLE_RUNS } from "../lib/harness/sample-runs.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const cli = fileURLToPath(new URL("./verdict.ts", import.meta.url));

function run(args: string[], stdin?: string) {
  const result = spawnSync(
    process.execPath,
    ["--experimental-strip-types", "--no-warnings", cli, ...args],
    { cwd: root, input: stdin, encoding: "utf8" },
  );
  return { code: result.status, out: result.stdout, err: result.stderr };
}

describe("harnessbench-verdict CLI", () => {
  it("examples/sample-runs.json is the app's sample runs file", () => {
    assert.deepEqual(
      JSON.parse(readFileSync(`${root}examples/sample-runs.json`, "utf8")),
      JSON.parse(JSON.stringify(SAMPLE_RUNS)),
    );
  });

  it("grades a runs file larger than the browser's storage limit", () => {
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
    const path = join(mkdtempSync(join(tmpdir(), "hb-verdict-")), "large.json");
    writeFileSync(path, JSON.stringify(runs));
    const { code, out, err } = run([path]);
    assert.equal(code, 0, err);
    const v = JSON.parse(out);
    assert.equal(v.comparisons[0].candidateBetter, 1);
  });

  it("exits 2 on an alpha outside 0 to 1 instead of calling p = 0.50 significant", () => {
    for (const alpha of ["2", "0", "-1"]) {
      const { code, out, err } = run(["examples/sample-runs.json", "--alpha", alpha]);
      assert.equal(code, 2, `--alpha ${alpha}`);
      assert.equal(out, "");
      assert.match(err, /alpha must be between 0 and 1/);
    }
    assert.equal(run(["examples/sample-runs.json", "--min-relative-gain", "-5"]).code, 2);
  });

  it("prints harness names from a runs file, and keeps ids in JSON", () => {
    const md = run(["examples/sample-runs.json", "--format", "markdown"]);
    assert.equal(md.code, 0);
    assert.match(md.out, /\| Generate only \(baseline\) \|/);
    assert.match(md.out, /\*\*Test and repair vs Generate only:\*\*/);
    const json = JSON.parse(run(["examples/sample-runs.json"]).out);
    assert.equal(json.baseline, "generate-only");
    assert.equal(json.names["test-and-repair"], "Test and repair");
  });

  it("--all-pairs compares every pair, and --fail-on-regression reads only baseline pairs", () => {
    const results = [
      ...["a", "b", "c", "d", "e", "f", "g", "h"].flatMap((task) => [
        { task, harness: "base", passed: false },
        { task, harness: "x", passed: true },
        { task, harness: "y", passed: false },
      ]),
    ];
    const input = JSON.stringify({ kind: "harnessbench-verdict-input", results });
    const all = run(["-", "--all-pairs", "--fail-on-regression"], input);
    const v = JSON.parse(all.out);
    assert.equal(v.multiplicity.pairs, "all");
    assert.equal(v.comparisons.length, 3);
    // y is significantly worse than x, but x is not the baseline: no regression.
    const yVsX = v.comparisons.find((c: { baseline: string; candidate: string }) => c.baseline === "x");
    assert.equal(yVsX.leader, "baseline");
    assert.equal(yVsX.significant, true);
    assert.equal(all.code, 0);
  });

  it("grades a runs file and reports the file's harness ids", () => {
    const { code, out } = run(["examples/sample-runs.json"]);
    assert.equal(code, 0);
    const v = JSON.parse(out);
    assert.equal(v.kind, "harnessbench-verdict");
    assert.equal(v.baseline, "generate-only");
    assert.equal(v.comparisons[0].candidate, "test-and-repair");
    assert.equal(v.comparisons[0].p, 0.5);
    assert.equal(v.seed, 20261205);
  });

  it("reads a verdict input from stdin and applies flags", () => {
    const input = readFileSync(`${root}examples/verdict-input.json`, "utf8");
    const { code, out } = run(
      ["-", "--seed", "9", "--resamples", "4000", "--min-relative-gain", "0.1"],
      input,
    );
    assert.equal(code, 0);
    const v = JSON.parse(out);
    assert.equal(v.seed, 9);
    assert.equal(v.resamples, 4000);
    assert.equal(v.comparisons[0].bar.cleared, false);
  });

  it("writes Markdown", () => {
    const { code, out } = run(["examples/verdict-input.json", "--format", "markdown"]);
    assert.equal(code, 0);
    assert.match(out, /^## HarnessBench verdict/);
    assert.match(out, /Could be chance/);
  });

  it("exits 1 on a significant regression only with --fail-on-regression", () => {
    const results = [];
    for (let i = 0; i < 8; i++) {
      results.push(
        { task: `t${i}`, harness: "base", passed: true },
        { task: `t${i}`, harness: "cand", passed: false },
      );
    }
    const input = JSON.stringify({ results });
    assert.equal(run([], input).code, 0);
    assert.equal(run(["--fail-on-regression"], input).code, 1);
  });

  it("exits 2 on bad input or flags", () => {
    assert.equal(run([], "not json").code, 2);
    assert.equal(run([], "{}").code, 2);
    assert.equal(
      run(
        ["--resamples", "10"],
        JSON.stringify({ results: [{ task: "a", harness: "x", passed: true }] }),
      ).code,
      2,
    );
    assert.equal(run(["--bogus"]).code, 2);
    assert.equal(run([], JSON.stringify({ kind: "something-else" })).code, 2);
  });
});
