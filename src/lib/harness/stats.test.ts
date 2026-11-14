import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseRunsFile } from "./ingest.ts";
import { evidenceSentence, experimentInsight, pairedComparison, summarize } from "./metrics.ts";
import { SAMPLE_RUNS } from "./sample-runs.ts";
import { seedExperiments } from "./seed.ts";
import { binomialCdfHalf, minimumDisagreements, moreDisagreementsNeeded, signTestP, wilson } from "./stats.ts";
import type { ExecutionRun } from "./types.ts";

const close = (actual: number, expected: number, digits = 4) =>
  assert.equal(Number(actual.toFixed(digits)), Number(expected.toFixed(digits)));

describe("exact sign test", () => {
  it("matches hand-computed binomial tails", () => {
    close(binomialCdfHalf(0, 3), 0.125);
    close(binomialCdfHalf(1, 4), 5 / 16);
    close(signTestP(3, 0), 0.25);
    close(signTestP(2, 0), 0.5);
    close(signTestP(6, 0), 0.03125);
    close(signTestP(5, 0), 0.0625);
    assert.equal(signTestP(0, 0), 1);
    assert.equal(signTestP(2, 2), 1);
    close(signTestP(8, 2), 0.109375);
  });

  it("needs at least six one-sided disagreements to clear 0.05", () => {
    assert.equal(minimumDisagreements(), 6);
    assert.equal(moreDisagreementsNeeded(3, 0), 3);
    assert.equal(moreDisagreementsNeeded(6, 0), 0);
    assert.equal(moreDisagreementsNeeded(1, 1), null);
  });

  it("gives a Wilson interval that stays inside [0, 1]", () => {
    const { low, high } = wilson(8, 10);
    close(low, 0.4902, 3);
    close(high, 0.9433, 3);
    assert.deepEqual(wilson(0, 0), { low: 0, high: 1 });
    assert.ok(wilson(10, 10).high <= 1);
  });
});

describe("paired comparison", () => {
  it("pins the seeded coding study at p = 0.25", () => {
    const study = seedExperiments().find((item) => item.id === "exp_coding_verify")!;
    const [base, cand] = study.versionIds;
    assert.equal(summarize(study.runs, base, "a").successes, 5);
    assert.equal(summarize(study.runs, cand, "b").successes, 8);
    const comparison = pairedComparison(study.runs, base, cand);
    assert.equal(comparison.candidateBetter, 3);
    assert.equal(comparison.baselineBetter, 0);
    close(comparison.p, 0.25);
    assert.equal(comparison.significant, false);
    assert.equal(comparison.method, "mcnemar");
  });

  it("pins the sample runs file at p = 0.50", () => {
    const parsed = parseRunsFile(SAMPLE_RUNS, "2026-10-10T09:00:00.000Z");
    if ("error" in parsed) assert.fail(parsed.error);
    const [base, cand] = parsed.experiment.versionIds;
    const comparison = pairedComparison(parsed.experiment.runs, base, cand);
    assert.equal(comparison.candidateBetter, 2);
    assert.equal(comparison.baselineBetter, 0);
    close(comparison.p, 0.5);
  });

  it("qualifies both headlines instead of naming a winner", () => {
    const names = new Map<string, string>();
    for (const study of seedExperiments()) {
      const text = experimentInsight(study, names);
      assert.match(text, /could be chance|no evidence either way|unlikely to be chance/);
      assert.doesNotMatch(text, /completes \d+% of tasks versus/);
    }
    const parsed = parseRunsFile(SAMPLE_RUNS, "2026-10-10T09:00:00.000Z");
    if ("error" in parsed) assert.fail(parsed.error);
    const text = experimentInsight(parsed.experiment, new Map());
    assert.match(text, /could be chance/);
    assert.match(text, /Changed from Generate only to Test and repair: /);
  });

  it("averages repeats per task instead of pooling them", () => {
    const run = (task: string, harness: string, trial: number, passed: boolean) =>
      ({ taskId: task, harnessVersionId: harness, trial, evaluation: { passed } }) as unknown as ExecutionRun;
    // Task t1: A 1/3, B 3/3. Task t2: A 2/3, B 2/3. Six B passes on t1 must count as one task.
    const runs = [
      run("t1", "A", 0, true), run("t1", "A", 1, false), run("t1", "A", 2, false),
      run("t1", "B", 0, true), run("t1", "B", 1, true), run("t1", "B", 2, true),
      run("t2", "A", 0, true), run("t2", "A", 1, true), run("t2", "A", 2, false),
      run("t2", "B", 0, true), run("t2", "B", 1, false), run("t2", "B", 2, true),
    ];
    const comparison = pairedComparison(runs, "A", "B");
    assert.equal(comparison.tasks, 2);
    assert.equal(comparison.candidateBetter, 1);
    assert.equal(comparison.same, 1);
    assert.equal(comparison.method, "sign");
    close(comparison.p, 1);
    assert.match(evidenceSentence(comparison, "A", "B"), /1 task differ/);
  });
});
