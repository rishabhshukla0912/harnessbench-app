import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createRng } from "./rng.ts";
import {
  holm,
  mcnemarExactP,
  minimumDisagreements,
  moreDisagreementsNeeded,
  signTestP,
} from "./paired-test.ts";
import { pairedTaskBootstrap, quantileSorted, taskBootstrap } from "./bootstrap.ts";
import { meanPassAtK, passAtK } from "./pass-at-k.ts";
import { verdict, type AttemptResult } from "./verdict.ts";

describe("rng", () => {
  it("is deterministic per seed and differs across seeds", () => {
    const a = createRng(5);
    const b = createRng(5);
    const c = createRng(6);
    const xs = [a.nextUint32(), a.nextUint32(), a.nextUint32()];
    assert.deepEqual(xs, [b.nextUint32(), b.nextUint32(), b.nextUint32()]);
    assert.notDeepEqual(xs, [c.nextUint32(), c.nextUint32(), c.nextUint32()]);
  });
  it("rejects seeds outside 32 bits", () => {
    assert.throws(() => createRng(-1));
    assert.throws(() => createRng(2 ** 32));
    assert.throws(() => createRng(1.5));
  });
  it("int(n) stays in range and is roughly uniform", () => {
    const rng = createRng(9);
    const counts = [0, 0, 0, 0, 0];
    for (let i = 0; i < 50_000; i++) counts[rng.int(5)] += 1;
    for (const count of counts) assert.ok(Math.abs(count - 10_000) < 400, String(counts));
  });
});

describe("paired tests", () => {
  it("McNemar exact equals the sign test on discordant pairs", () => {
    assert.equal(mcnemarExactP(6, 0), signTestP(6, 0));
    assert.ok(Math.abs(signTestP(6, 0) - 0.03125) < 1e-12);
  });
  it("keeps the existing helpers", () => {
    assert.equal(minimumDisagreements(), 6);
    assert.equal(moreDisagreementsNeeded(3, 0), 3);
    assert.equal(moreDisagreementsNeeded(1, 1), null);
  });
  it("Holm: worked example", () => {
    // p sorted 0.01, 0.02, 0.04 with m = 3 → 0.03, 0.04, 0.04 (monotone).
    const adjusted = holm([0.04, 0.01, 0.02]);
    assert.deepEqual(
      adjusted.map((p) => Number(p.toFixed(12))),
      [0.04, 0.03, 0.04],
    );
    assert.deepEqual(holm([0.5]), [0.5]);
    assert.deepEqual(holm([0.6, 0.9]), [1, 1]);
    assert.deepEqual(holm([]), []);
  });
});

describe("bootstrap", () => {
  it("records seed, resamples, level and method", () => {
    const interval = taskBootstrap([0, 0.5, 1, 1], { seed: 3, resamples: 2500 })!;
    assert.equal(interval.seed, 3);
    assert.equal(interval.resamples, 2500);
    assert.equal(interval.level, 0.95);
    assert.equal(interval.method, "expanded-percentile");
    assert.equal(interval.tasks, 4);
    assert.ok(interval.low <= interval.estimate && interval.estimate <= interval.high);
  });
  it("refuses fewer than 2000 resamples", () => {
    assert.throws(() => taskBootstrap([0, 1], { resamples: 1999 }));
  });
  it("same seed, same interval", () => {
    const rates = [0, 0.2, 0.4, 1, 0.8];
    assert.deepEqual(taskBootstrap(rates, { seed: 11 }), taskBootstrap(rates, { seed: 11 }));
  });
  it("expanded interval contains the percentile interval", () => {
    const rates = [0, 0.2, 0.4, 1, 0.8, 0.6, 0.6, 0.2];
    const wide = taskBootstrap(rates, { seed: 1 })!;
    const narrow = taskBootstrap(rates, { seed: 1, method: "percentile" })!;
    assert.ok(wide.low <= narrow.low && wide.high >= narrow.high);
  });
  it("handles no tasks and one task", () => {
    assert.equal(taskBootstrap([]), null);
    const one = taskBootstrap([0.4])!;
    assert.equal(one.low, 0.4);
    assert.equal(one.high, 0.4);
  });
  it("quantile type 7", () => {
    assert.equal(quantileSorted([1, 2, 3, 4], 0.5), 2.5);
    assert.equal(quantileSorted([1, 2, 3, 4], 0), 1);
    assert.equal(quantileSorted([1, 2, 3, 4], 1), 4);
  });
  it("paired: a resample with a zero baseline makes the upper bound unbounded, not undefined", () => {
    const result = pairedTaskBootstrap(
      [
        { baseline: 1, candidate: 1 },
        { baseline: 0, candidate: 1 },
        { baseline: 0, candidate: 0 },
      ],
      { seed: 4 },
    )!;
    assert.ok(result.relativeGain);
    assert.equal(result.relativeGain.high, Infinity);
    assert.ok(Number.isFinite(result.relativeGain.low));
  });
  it("paired: relative gain is null when the baseline passes nothing", () => {
    const result = pairedTaskBootstrap([
      { baseline: 0, candidate: 1 },
      { baseline: 0, candidate: 0.5 },
    ])!;
    assert.equal(result.relativeGain, null);
    assert.equal(result.difference.estimate, 0.75);
  });
  it("paired: a large consistent gain has a positive lower bound", () => {
    const pairs = Array.from({ length: 20 }, (_, i) => ({
      baseline: (i % 4) / 8,
      candidate: 0.5 + (i % 4) / 8,
    }));
    const result = pairedTaskBootstrap(pairs, { seed: 2 })!;
    assert.ok(result.difference.low > 0.4);
    assert.ok(result.relativeGain!.low > 0.5);
  });
});

describe("pass@k", () => {
  it("matches the textbook values", () => {
    assert.equal(passAtK(5, 0, 1), 0);
    assert.equal(passAtK(5, 5, 3), 1);
    assert.ok(Math.abs(passAtK(5, 2, 1) - 0.4) < 1e-15);
    assert.ok(Math.abs(passAtK(10, 3, 5) - (1 - 21 / 252)) < 1e-12);
  });
  it("rejects impossible arguments", () => {
    assert.throws(() => passAtK(5, 6, 1));
    assert.throws(() => passAtK(5, 2, 0));
    assert.throws(() => passAtK(5, 2, 6));
  });
  it("mean over tasks skips tasks with fewer than k samples", () => {
    assert.equal(meanPassAtK([{ n: 1, c: 1 }], 2), null);
    assert.ok(
      Math.abs(
        meanPassAtK(
          [
            { n: 4, c: 0 },
            { n: 4, c: 4 },
            { n: 1, c: 1 },
          ],
          2,
        )! - 0.5,
      ) < 1e-15,
    );
  });
});

function results(
  spec: Record<string, Record<string, boolean[]>>,
  tokens?: Record<string, number>,
): AttemptResult[] {
  const out: AttemptResult[] = [];
  for (const [harness, tasks] of Object.entries(spec)) {
    for (const [task, passes] of Object.entries(tasks)) {
      for (const passed of passes)
        out.push({ task, harness, passed, ...(tokens ? { tokens: tokens[harness] } : {}) });
    }
  }
  return out;
}

describe("verdict", () => {
  const four = {
    base: { a: [false], b: [false], c: [true], d: [false] },
    cand: { a: [true], b: [true], c: [true], d: [false] },
  };

  it("one attempt per task: exact McNemar, the sample file's p = 0.50", () => {
    const v = verdict({ results: results(four) });
    assert.equal(v.kind, "harnessbench-verdict");
    assert.equal(v.baseline, "base");
    const [c] = v.comparisons;
    assert.equal(c.method, "mcnemar");
    assert.equal(c.candidateBetter, 2);
    assert.equal(c.baselineBetter, 0);
    assert.equal(c.p, 0.5);
    assert.equal(c.pAdjusted, 0.5);
    assert.equal(c.significant, false);
    assert.equal(v.multiplicity.method, "none");
    assert.equal(v.harnesses[0].passRate, 0.25);
    assert.equal(v.harnesses[1].passRate, 0.75);
  });

  it("repeats: one task counts once, method is permutation", () => {
    const v = verdict({
      results: results({
        base: { a: [true, false, false], b: [true, true, true] },
        cand: { a: [true, true, false], b: [true, true, true] },
      }),
    });
    const [c] = v.comparisons;
    assert.equal(c.method, "permutation");
    assert.equal(c.candidateBetter, 1);
    assert.equal(c.same, 1);
    assert.equal(v.harnesses[0].attempts, 6);
  });

  it("three harnesses: Holm-adjusted p decides significance", () => {
    const tasks = Array.from({ length: 12 }, (_, i) => `t${i}`);
    const make = (passing: number) => Object.fromEntries(tasks.map((t, i) => [t, [i < passing]]));
    const v = verdict({ results: results({ base: make(2), x: make(9), y: make(4) }) });
    assert.equal(v.multiplicity.method, "holm");
    assert.equal(v.multiplicity.comparisons, 2);
    const [x, y] = v.comparisons;
    assert.ok(x.pAdjusted >= x.p);
    assert.deepEqual([x.pAdjusted, y.pAdjusted], holm([x.p, y.p]));
    assert.equal(x.significant, x.pAdjusted < 0.05);
    assert.equal(y.significant, y.pAdjusted < 0.05);
  });

  it("all pairs: every pair once, Holm across all of them", () => {
    const tasks = Array.from({ length: 12 }, (_, i) => `t${i}`);
    const make = (passing: number) => Object.fromEntries(tasks.map((t, i) => [t, [i < passing]]));
    const input = { results: results({ base: make(2), x: make(9), y: make(4) }) };
    const all = verdict({ ...input, pairs: "all" });
    assert.deepEqual(
      all.comparisons.map((c) => `${c.candidate} vs ${c.baseline}`),
      ["x vs base", "y vs base", "y vs x"],
    );
    assert.deepEqual(all.multiplicity, { method: "holm", comparisons: 3, pairs: "all" });
    assert.deepEqual(
      all.comparisons.map((c) => c.pAdjusted),
      holm(all.comparisons.map((c) => c.p)),
    );
    // Raw p-values for the shared pairs do not change; only the adjustment family grows.
    const baseOnly = verdict(input);
    assert.deepEqual(
      all.comparisons.slice(0, 2).map((c) => c.p),
      baseOnly.comparisons.map((c) => c.p),
    );
    assert.ok(all.comparisons[0].pAdjusted >= baseOnly.comparisons[0].pAdjusted);
    assert.equal(baseOnly.multiplicity.pairs, "baseline");
    assert.ok(baseOnly.notes.some((note) => /choice of baseline/.test(note)));
    assert.ok(!all.notes.some((note) => /choice of baseline/.test(note)));
  });

  it("all pairs with two harnesses is the single comparison", () => {
    const one = verdict({ results: results(four) });
    const all = verdict({ results: results(four), pairs: "all" });
    assert.deepEqual(all.comparisons, one.comparisons);
    assert.throws(() => verdict({ results: results(four), pairs: "some" as "all" }), /pairs must be/);
  });

  it("missing tasks are left out, never scored as zero", () => {
    const v = verdict({
      results: results({
        base: { a: [true], b: [true], c: [true] },
        cand: { a: [true], b: [true] },
      }),
    });
    assert.equal(v.comparisons[0].tasks, 2);
    assert.equal(v.comparisons[0].baselineBetter, 0);
    assert.deepEqual(v.unmatchedTasks, [{ harness: "cand", missing: ["c"] }]);
  });

  it("bar: needs the relative-gain lower bound and tokens not higher", () => {
    const tasks = Array.from({ length: 20 }, (_, i) => `t${i}`);
    const base = Object.fromEntries(
      tasks.map((t, i) => [t, [i % 4 === 0, false, i % 2 === 0, false]]),
    );
    const cand = Object.fromEntries(tasks.map((t) => [t, [true, true, true, false]]));
    const cheap = verdict({
      results: results({ base, cand }, { base: 1000, cand: 900 }),
      bar: { minRelativeGain: 0.1 },
    });
    assert.equal(cheap.comparisons[0].bar!.cleared, true, cheap.comparisons[0].bar!.reason);
    const pricey = verdict({
      results: results({ base, cand }, { base: 1000, cand: 1100 }),
      bar: { minRelativeGain: 0.1 },
    });
    assert.equal(pricey.comparisons[0].bar!.cleared, false);
    assert.match(pricey.comparisons[0].bar!.reason, /more tokens/);
    const noTokens = verdict({ results: results({ base, cand }), bar: { minRelativeGain: 0.1 } });
    assert.equal(noTokens.comparisons[0].bar!.cleared, false);
    const ignoreTokens = verdict({
      results: results({ base, cand }),
      bar: { minRelativeGain: 0.1, tokensNotHigher: false },
    });
    assert.equal(ignoreTokens.comparisons[0].bar!.cleared, true);
  });

  it("bar: an interval spanning zero never clears", () => {
    const tasks = Array.from({ length: 10 }, (_, i) => `t${i}`);
    const base = Object.fromEntries(tasks.map((t, i) => [t, [i < 5]]));
    const cand = Object.fromEntries(tasks.map((t, i) => [t, [i > 0 && i < 7]]));
    const v = verdict({
      results: results({ base, cand }, { base: 1, cand: 1 }),
      bar: { minRelativeGain: 0.1 },
    });
    const c = v.comparisons[0];
    assert.ok(Math.abs(c.relativeGain!.estimate - 0.2) < 1e-12);
    assert.ok(c.difference!.low < 0 && c.difference!.high > 0);
    assert.ok(c.relativeGain!.low < 0.1);
    assert.equal(c.bar!.cleared, false);
  });

  it("is deterministic and records seed and resamples", () => {
    const a = verdict({ results: results(four), seed: 77, resamples: 3000 });
    const b = verdict({ results: results(four), seed: 77, resamples: 3000 });
    assert.deepEqual(a, b);
    assert.equal(a.seed, 77);
    assert.equal(a.resamples, 3000);
    assert.equal(a.harnesses[0].interval!.seed, 77);
    assert.equal(a.comparisons[0].difference!.seed, 77);
  });

  it("honors baseline and harness order", () => {
    const v = verdict({ results: results(four), baseline: "cand" });
    assert.equal(v.baseline, "cand");
    assert.equal(v.comparisons[0].candidate, "base");
    assert.equal(v.comparisons[0].leader, "baseline");
  });

  it("rejects malformed input", () => {
    assert.throws(() =>
      verdict({ results: [{ task: "a", harness: "x", passed: "yes" as unknown as boolean }] }),
    );
    assert.throws(() => verdict({ results: results(four), baseline: "nope" }));
    assert.throws(() => verdict({ results: results(four), harnesses: ["base"] }));
    assert.throws(() => verdict({ results: results(four), resamples: 100 }));
  });
});

describe("verdict options", () => {
  const input = (extra: object) => ({
    results: [
      { task: "t1", harness: "base", passed: false },
      { task: "t1", harness: "cand", passed: true },
      { task: "t2", harness: "base", passed: true },
      { task: "t2", harness: "cand", passed: false },
    ],
    ...extra,
  });

  it("rejects an alpha outside 0 to 1", () => {
    for (const alpha of [0, -0.1, 1, 2, Number.NaN]) {
      assert.throws(() => verdict(input({ alpha })), /alpha must be between 0 and 1/, `alpha ${alpha}`);
    }
    assert.equal(verdict(input({ alpha: 0.1 })).alpha, 0.1);
  });

  it("rejects a relative-gain bar at or below -100%, which always clears", () => {
    assert.throws(() => verdict(input({ bar: { minRelativeGain: -5 } })), /minRelativeGain must be above -1/);
    assert.throws(() => verdict(input({ bar: { minRelativeGain: -1 } })), /minRelativeGain must be above -1/);
    assert.ok(verdict(input({ bar: { minRelativeGain: -0.5 } })).comparisons[0].bar);
  });
});
