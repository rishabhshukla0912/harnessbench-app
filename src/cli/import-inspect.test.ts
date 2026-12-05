import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const noZstd = typeof (zlib as unknown as Record<string, unknown>).zstdDecompressSync !== "function";

const root = fileURLToPath(new URL("../../", import.meta.url));
const cli = fileURLToPath(new URL("./import-inspect.ts", import.meta.url));
const verdictCli = fileURLToPath(new URL("./verdict.ts", import.meta.url));

function run(file: string, args: string[], stdin?: string) {
  const result = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", file, ...args], {
    cwd: root,
    input: stdin,
    encoding: "utf8",
  });
  return { code: result.status, out: result.stdout, err: result.stderr };
}

describe("harnessbench-import-inspect CLI", () => {
  it("converts two .eval logs into a runs file the verdict CLI grades", { skip: noZstd }, () => {
    const converted = run(cli, ["examples/inspect/base.eval", "examples/inspect/candidate.eval", "--harness-name", "base", "--harness-name", "candidate"]);
    assert.equal(converted.code, 0, converted.err);
    const runs = JSON.parse(converted.out);
    assert.equal(runs.kind, "harnessbench-runs");
    const v = run(verdictCli, ["-"], converted.out);
    assert.equal(v.code, 0, v.err);
    const verdict = JSON.parse(v.out);
    assert.equal(verdict.comparisons[0].method, "permutation");
    assert.equal(verdict.harnesses[0].harness, "base");
  });

  it("exits 2 with one log", () => {
    const { code, err } = run(cli, ["examples/inspect/base.eval"]);
    assert.equal(code, 2);
    assert.match(err, /at least two logs/);
  });
});
