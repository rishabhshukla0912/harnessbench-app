import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SEED_CONFIGS } from "./data.ts";
import { experimentBundle, readBundle, workspaceBundle } from "./export.ts";
import { parseRunsFile } from "./ingest.ts";
import { SAMPLE_RUNS } from "./sample-runs.ts";
import { seedExperiments } from "./seed.ts";
import type { Experiment } from "./types.ts";

const sample = (() => {
  const parsed = parseRunsFile(SAMPLE_RUNS, SAMPLE_RUNS.createdAt);
  if ("error" in parsed) throw new Error(parsed.error);
  return parsed.experiment;
})();
const simulated = seedExperiments(SEED_CONFIGS);

/** A bundle as the app writes it, then through JSON, the way a file travels. */
function bundle(experiments: Experiment[], configs = SEED_CONFIGS): Record<string, unknown> {
  return JSON.parse(JSON.stringify(workspaceBundle({ configs, customTasks: [], experiments, labRuns: [] })));
}

function experimentsOf(result: ReturnType<typeof readBundle>): Experiment[] {
  if ("error" in result) throw new Error(result.error);
  return result.experiments;
}

const passedOf = (experiment: Experiment) => experiment.runs.map((run) => run.evaluation.passed);

describe("readBundle", () => {
  it("round-trips the app's own workspace export unchanged", () => {
    const result = readBundle(bundle([sample, ...simulated]));
    if ("error" in result) throw new Error(result.error);
    assert.equal(result.experiments.length, 1 + simulated.length);
    assert.doesNotMatch(result.label, /Left out/);
    assert.deepEqual(JSON.parse(JSON.stringify(result.experiments[0])), JSON.parse(JSON.stringify(sample)));
    for (const [index, original] of simulated.entries()) {
      const read: Experiment = result.experiments[index + 1];
      assert.equal(read.source, undefined);
      assert.deepEqual(passedOf(read), passedOf(original));
      assert.equal(read.runs.length, original.runs.length);
    }
  });

  it("reruns a simulated experiment instead of trusting its stored pass/fail", () => {
    const file = bundle([simulated[0]]);
    const stored = (file.experiments as Experiment[])[0];
    for (const run of stored.runs) {
      run.status = "passed";
      run.evaluation.passed = true;
      run.evaluation.assertions = run.evaluation.assertions.map((item) => ({ ...item, passed: true }));
    }
    const [read] = experimentsOf(readBundle(file));
    assert.deepEqual(passedOf(read), passedOf(simulated[0]));
    assert.ok(read.runs.some((run) => !run.evaluation.passed));
  });

  it("will not relabel simulated runs as imported", () => {
    const file = bundle([simulated[0]]);
    (file.experiments as Experiment[])[0].source = "imported";
    const result = readBundle(file);
    assert.ok("error" in result || result.experiments.every((item) => item.source !== "imported"));
    if (!("error" in result)) assert.match(result.label, /Left out 1 experiment that did not check out/);
  });

  it("rebuilds a simulated experiment from the app's own harness versions when the bundle has none", () => {
    const file = bundle([simulated[0]], []);
    assert.equal("error" in readBundle(file), true);
    const [read] = experimentsOf(readBundle(file, { configs: SEED_CONFIGS }));
    assert.deepEqual(passedOf(read), passedOf(simulated[0]));
  });

  it("recomputes pass/fail on imported runs from their checklist", () => {
    const file = bundle([sample]);
    const stored = (file.experiments as Experiment[])[0];
    const failed = stored.runs.filter((run) => !run.evaluation.passed);
    assert.ok(failed.length > 0);
    for (const run of failed) {
      run.status = "passed";
      run.evaluation.passed = true;
    }
    const [read] = experimentsOf(readBundle(file));
    assert.deepEqual(passedOf(read), passedOf(sample));
    for (const run of read.runs) assert.equal(run.status, run.evaluation.passed ? "passed" : "failed");
  });

  it("leaves out imported experiments whose runs do not line up", () => {
    const cases: ((experiment: Experiment) => void)[] = [
      (experiment) => experiment.runs.pop(),
      (experiment) => (experiment.runs[0].taskId = "no-such-task"),
      (experiment) => (experiment.runs[0].harnessVersionId = "elsewhere"),
      (experiment) => (experiment.runs[1].id = experiment.runs[0].id),
      (experiment) => (experiment.runs[0].evaluation.assertions = []),
      (experiment) => ((experiment.runs[0] as unknown as Record<string, unknown>).costUsd = "free"),
      (experiment) => (experiment.harnesses = []),
    ];
    for (const [index, change] of cases.entries()) {
      const file = bundle([sample, simulated[0]]);
      change((file.experiments as Experiment[])[0]);
      const result = readBundle(file);
      if ("error" in result) throw new Error(result.error);
      assert.equal(result.experiments.length, 1, `case ${index}`);
      assert.equal(result.experiments[0].source, undefined, `case ${index}`);
      assert.match(result.label, /Left out 1 experiment/, `case ${index}`);
    }
  });

  it("checks a single-experiment export the same way", () => {
    const file = JSON.parse(
      JSON.stringify(experimentBundle({ experiment: sample, suiteName: "Imported", insight: "", columns: [], tasks: [] })),
    );
    assert.equal(experimentsOf(readBundle(file)).length, 1);
    file.experiment.runs.pop();
    const result = readBundle(file);
    assert.equal("error" in result, true);
    if ("error" in result) assert.match(result.error, /does not check out/);
  });
});
