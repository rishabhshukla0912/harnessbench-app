import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { normalCdf, normalQuantile, studentTQuantile } from "./distributions.ts";
import { passAtK } from "./pass-at-k.ts";
import { signFlipPermutationP, signTestP } from "./paired-test.ts";
import { taskBootstrap } from "./bootstrap.ts";

// Fixtures come from scripts/golden/make_golden.py (SciPy and NumPy). Regenerate there, never by hand.
const load = (name: string) =>
  JSON.parse(readFileSync(new URL(`./golden/${name}`, import.meta.url), "utf8"));

describe("golden: exact sign test against SciPy binomtest", () => {
  const golden = load("scipy-binomtest.json");
  it("has at least 20 cases", () => assert.ok(golden.cases.length >= 20));
  for (const row of golden.cases) {
    it(`(${row.wins}, ${row.losses}) → p = ${row.p}`, () => {
      const p = signTestP(row.wins, row.losses);
      assert.ok(Math.abs(p - row.p) <= 1e-9, `got ${p}, SciPy ${row.p}`);
    });
  }
});

describe("golden: distributions against SciPy", () => {
  const { cases } = load("scipy-distributions.json");
  it("normal CDF", () => {
    for (const row of cases.normalCdf)
      assert.ok(Math.abs(normalCdf(row.x) - row.cdf) <= 1e-12 + 1e-10 * row.cdf, `x=${row.x}`);
  });
  it("normal quantile", () => {
    for (const row of cases.normalQuantile)
      assert.ok(Math.abs(normalQuantile(row.p) - row.x) <= 1e-9, `p=${row.p}`);
  });
  it("Student t quantile", () => {
    for (const row of cases.studentTQuantile)
      assert.ok(
        Math.abs(studentTQuantile(row.p, row.df) - row.x) <= 1e-9 * Math.max(1, Math.abs(row.x)),
        `p=${row.p} df=${row.df}`,
      );
  });
});

describe("golden: unbiased pass@k against exact rational arithmetic", () => {
  const golden = load("pass-at-k.json");
  for (const row of golden.cases) {
    it(`n=${row.n} c=${row.c} k=${row.k}`, () =>
      assert.ok(Math.abs(passAtK(row.n, row.c, row.k) - row.passAtK) <= 1e-12));
  }
});

describe("golden: task-level bootstrap with repeats", () => {
  const golden = load("bootstrap-reference.json");
  it("has at least 5 cases with repeats", () => {
    assert.ok(golden.cases.length >= 5);
    for (const row of golden.cases) assert.ok(row.repeats > 1);
  });
  for (const row of golden.cases) {
    const rates = row.passes.map((p: number) => p / row.repeats);
    it(`${row.name}: matches the independent Python reference to 1e-9`, () => {
      const expanded = taskBootstrap(rates, { seed: row.seed, resamples: row.resamples })!;
      const plain = taskBootstrap(rates, {
        seed: row.seed,
        resamples: row.resamples,
        method: "percentile",
      })!;
      assert.ok(Math.abs(expanded.estimate - row.estimate) <= 1e-12);
      assert.ok(
        Math.abs(expanded.low - row.expandedPercentile.low) <= 1e-9,
        `low ${expanded.low} vs ${row.expandedPercentile.low}`,
      );
      assert.ok(
        Math.abs(expanded.high - row.expandedPercentile.high) <= 1e-9,
        `high ${expanded.high} vs ${row.expandedPercentile.high}`,
      );
      assert.ok(Math.abs(plain.low - row.percentile.low) <= 1e-9);
      assert.ok(Math.abs(plain.high - row.percentile.high) <= 1e-9);
      assert.equal(expanded.seed, row.seed);
      assert.equal(expanded.resamples, row.resamples);
    });
    it(`${row.name}: agrees with SciPy's bootstrap within one lattice step`, () => {
      const plain = taskBootstrap(rates, {
        seed: row.seed,
        resamples: 100_000,
        method: "percentile",
      })!;
      const step = 1 / (rates.length * row.repeats) + 1e-9;
      assert.ok(
        Math.abs(plain.low - row.scipyPercentile100k.low) <= step,
        `low ${plain.low} vs SciPy ${row.scipyPercentile100k.low}`,
      );
      assert.ok(
        Math.abs(plain.high - row.scipyPercentile100k.high) <= step,
        `high ${plain.high} vs SciPy ${row.scipyPercentile100k.high}`,
      );
    });
  }
});

describe("golden: sign-flip permutation test against brute-force enumeration", () => {
  // scripts/golden/make_permutation.py; agent-evaluation-methodology's paired.py checks the same file.
  const golden = load("permutation.json");
  for (const row of golden.cases) {
    it(`${row.name} → p = ${row.p}`, () => {
      const result = signFlipPermutationP(row.differences);
      assert.equal(result.method, "exact");
      assert.ok(Math.abs(result.p - row.p) <= 1e-9, `got ${result.p}, brute force ${row.p}`);
    });
  }
  it("equals the exact sign test when every difference is ±1", () => {
    for (const [wins, losses] of [[3, 0], [7, 2], [12, 12], [30, 18]]) {
      const diffs = [...Array(wins).fill(1), ...Array(losses).fill(-1), 0, 0];
      assert.ok(Math.abs(signFlipPermutationP(diffs).p - signTestP(wins, losses)) <= 1e-9);
    }
  });
  it("stays exact for 500 tasks of rates over 8 repeats", () => {
    const diffs = Array.from({ length: 500 }, (_, i) => (((i * 7) % 17) - 8) / 8);
    assert.equal(signFlipPermutationP(diffs).method, "exact");
  });
});
