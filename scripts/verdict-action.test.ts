import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const actionScript = fileURLToPath(new URL("./verdict-action.ts", import.meta.url));

function parseOutputs(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const heredoc = line.match(/^([^=<]+)<<(.+)$/);
    if (heredoc) {
      const [, key, delim] = heredoc;
      const body: string[] = [];
      i++;
      while (i < lines.length && lines[i] !== delim) {
        body.push(lines[i]);
        i++;
      }
      out[key] = body.join("\n");
      continue;
    }
    const eq = line.indexOf("=");
    if (eq > 0) {
      out[line.slice(0, eq)] = line.slice(eq + 1);
    }
  }
  return out;
}

function runAction(extraEnv: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "hb-action-"));
  const outputPath = join(dir, "github_output.txt");
  const summaryPath = join(dir, "github_summary.md");
  writeFileSync(outputPath, "", "utf8");
  writeFileSync(summaryPath, "", "utf8");

  const res = spawnSync(
    process.execPath,
    ["--experimental-strip-types", "--no-warnings", actionScript],
    {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        GITHUB_OUTPUT: outputPath,
        GITHUB_STEP_SUMMARY: summaryPath,
        ...extraEnv,
      },
    },
  );
  return {
    code: res.status,
    stdout: res.stdout,
    stderr: res.stderr,
    outputs: parseOutputs(readFileSync(outputPath, "utf8")),
    summary: readFileSync(summaryPath, "utf8"),
  };
}

function makeRegressingRunsFile(dir: string): string {
  const taskIds = Array.from({ length: 10 }, (_, i) => `task-${i + 1}`);
  const file = {
    kind: "harnessbench-runs",
    version: 1,
    name: "Regression check",
    tasks: taskIds.map((id) => ({
      id,
      name: `Task ${id}`,
      checks: [{ type: "tests_passed" }],
    })),
    harnesses: [
      { id: "baseline", name: "Baseline" },
      { id: "candidate", name: "Candidate" },
    ],
    runs: taskIds.flatMap((task) => [
      { task, harness: "baseline", events: [{ type: "run_end", ok: true }], outcome: { testsPassed: true } },
      { task, harness: "candidate", events: [{ type: "run_end", ok: false }], outcome: { testsPassed: false } },
    ]),
  };
  const path = join(dir, "regressing-runs.json");
  writeFileSync(path, JSON.stringify(file), "utf8");
  return path;
}

describe("verdict-action GitHub Action entrypoint", () => {
  it("passes on non-regressing runs and writes outputs and step summary", () => {
    const res = runAction({
      INPUT_RUNS_FILE: "examples/sample-runs.json",
      INPUT_FAIL_ON_REGRESSION: "true",
      INPUT_WRITE_SUMMARY: "true",
    });
    assert.equal(res.code, 0, res.stderr);
    assert.equal(res.outputs.verdict, "pass");
    assert.equal(res.outputs.regression_detected, "false");
    assert.equal(res.outputs.exit_code, "0");
    assert.ok(JSON.parse(res.outputs.verdict_json).kind === "harnessbench-verdict");
    assert.match(res.summary, /Gate status:\*\* PASS/);
    assert.match(res.summary, /## HarnessBench verdict/);
  });

  it("exits 1 on a statistically significant regression when fail-on-regression is true", () => {
    const dir = mkdtempSync(join(tmpdir(), "hb-reg-"));
    const regPath = makeRegressingRunsFile(dir);

    const res = runAction({
      INPUT_RUNS_FILE: regPath,
      INPUT_FAIL_ON_REGRESSION: "true",
      INPUT_ALPHA: "0.05",
      INPUT_WRITE_SUMMARY: "true",
    });
    assert.equal(res.code, 1, res.stderr);
    assert.equal(res.outputs.verdict, "regression");
    assert.equal(res.outputs.regression_detected, "true");
    assert.equal(res.outputs.exit_code, "1");
    assert.match(res.summary, /REGRESSION DETECTED/);
  });

  it("exits 0 on regression when fail-on-regression is false, while still reporting regression_detected=true", () => {
    const dir = mkdtempSync(join(tmpdir(), "hb-reg-nofail-"));
    const regPath = makeRegressingRunsFile(dir);

    const res = runAction({
      INPUT_RUNS_FILE: regPath,
      INPUT_FAIL_ON_REGRESSION: "false",
    });
    assert.equal(res.code, 0, res.stderr);
    assert.equal(res.outputs.verdict, "regression");
    assert.equal(res.outputs.regression_detected, "true");
    assert.equal(res.outputs.exit_code, "0");
  });

  it("exits 2 and reports verdict=error when the runs file is missing", () => {
    const res = runAction({
      INPUT_RUNS_FILE: "does-not-exist.json",
    });
    assert.equal(res.code, 2);
    assert.equal(res.outputs.verdict, "error");
    assert.equal(res.outputs.exit_code, "2");
  });
});
