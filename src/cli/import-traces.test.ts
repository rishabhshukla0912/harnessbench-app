import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { runsFileSchema } from "../lib/harness/ingest.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const importCli = fileURLToPath(new URL("./import-traces.ts", import.meta.url));
const verdictCli = fileURLToPath(new URL("./verdict.ts", import.meta.url));

function runCli(script: string, args: string[]) {
  const result = spawnSync(
    process.execPath,
    ["--experimental-strip-types", "--no-warnings", script, ...args],
    { cwd: root, encoding: "utf8" },
  );
  return { code: result.status, out: result.stdout, err: result.stderr };
}

describe("import-traces CLI", () => {
  it("converts paired CauseKeel files and feeds directly into harnessbench-verdict", () => {
    const dir = mkdtempSync(join(tmpdir(), "hb-import-traces-"));
    const outPath = join(dir, "causekeel-runs.json");
    const res = runCli(importCli, [
      "--format",
      "causekeel",
      "--baseline",
      "examples/traces/causekeel-baseline.json",
      "--candidate",
      "examples/traces/causekeel-candidate.json",
      "--baseline-name",
      "RAG Base",
      "--candidate-name",
      "RAG Rerank",
      "--out",
      outPath,
    ]);
    assert.equal(res.code, 0, res.err);
    const runs = JSON.parse(readFileSync(outPath, "utf8"));
    assert.equal(runsFileSchema.safeParse(runs).success, true);

    const verdictRes = runCli(verdictCli, [outPath]);
    assert.equal(verdictRes.code, 0, verdictRes.err);
    const verdict = JSON.parse(verdictRes.out);
    assert.equal(verdict.kind, "harnessbench-verdict");
    assert.equal(verdict.comparisons[0].candidateBetter, 1);
  });

  it("auto-detects Langfuse and OTel combined exports on stdout", () => {
    const lf = runCli(importCli, ["examples/traces/langfuse-export.json"]);
    assert.equal(lf.code, 0, lf.err);
    const lfRuns = JSON.parse(lf.out);
    assert.equal(runsFileSchema.safeParse(lfRuns).success, true);

    const otel = runCli(importCli, ["examples/traces/otel-export.json"]);
    assert.equal(otel.code, 0, otel.err);
    const otelRuns = JSON.parse(otel.out);
    assert.equal(runsFileSchema.safeParse(otelRuns).success, true);
  });

  it("exits non-zero on missing files or invalid flags", () => {
    const missing = runCli(importCli, ["nonexistent-file.json"]);
    assert.equal(missing.code, 1);
    assert.match(missing.err, /nonexistent-file.json/);

    const badFmt = runCli(importCli, ["--format", "unknown", "examples/traces/otel-export.json"]);
    assert.equal(badFmt.code, 1);
    assert.match(badFmt.err, /--format must be/);
  });
});
