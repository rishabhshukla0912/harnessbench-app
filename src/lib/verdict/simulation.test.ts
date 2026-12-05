import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createRng, type Rng } from "./rng.ts";
import { pairedTaskBootstrap, taskBootstrap } from "./bootstrap.ts";
import { holm, signFlipPermutationP, signTestP, wilson } from "./paired-test.ts";

/*
 * Simulations behind the acceptance criteria in docs/verdict-engine.md.
 * Seeded and single-threaded, so every run prints the same numbers.
 * Task difficulty is heterogeneous: each task's pass probability is drawn from a fixed set.
 */

function binomial(rng: Rng, n: number, p: number): number {
  let k = 0;
  for (let i = 0; i < n; i++) if (rng.next() < p) k += 1;
  return k;
}

function draw(rng: Rng, levels: number[]): number {
  return levels[rng.int(levels.length)];
}

describe("simulation: interval coverage with repeats", () => {
  // 10 tasks × 5 repeats, pass probability 0.1, 0.5 or 0.9 per task, true population mean 0.5.
  const datasets = 2000;
  const tasks = 10;
  const repeats = 5;
  const levels = [0.1, 0.5, 0.9];
  const truth = 0.5;
  const rng = createRng(101);
  let bootHits = 0;
  let percentileHits = 0;
  let wilsonHits = 0;
  for (let d = 0; d < datasets; d++) {
    const rates: number[] = [];
    let passes = 0;
    for (let t = 0; t < tasks; t++) {
      const k = binomial(rng, repeats, draw(rng, levels));
      passes += k;
      rates.push(k / repeats);
    }
    const interval = taskBootstrap(rates, { seed: d, resamples: 2000 })!;
    if (interval.low <= truth && truth <= interval.high) bootHits += 1;
    const plain = taskBootstrap(rates, { seed: d, resamples: 2000, method: "percentile" })!;
    if (plain.low <= truth && truth <= plain.high) percentileHits += 1;
    const w = wilson(passes, tasks * repeats);
    if (w.low <= truth && truth <= w.high) wilsonHits += 1;
  }
  const bootCoverage = bootHits / datasets;
  const wilsonCoverage = wilsonHits / datasets;
  const percentileCoverage = percentileHits / datasets;
  console.log(
    `# coverage 10x5: task bootstrap (expanded percentile) ${(bootCoverage * 100).toFixed(1)}%, plain percentile ${(percentileCoverage * 100).toFixed(1)}%, pooled Wilson ${(wilsonCoverage * 100).toFixed(1)}% (${datasets} datasets, 2000 resamples)`,
  );

  it("task-level bootstrap covers the true mean at least 93% of the time", () => {
    assert.ok(bootCoverage >= 0.93, `coverage ${bootCoverage}`);
  });
  it("pooled Wilson, the old interval, undercovers in the same setting", () => {
    assert.ok(wilsonCoverage < 0.85, `coverage ${wilsonCoverage}`);
  });
});

describe("simulation: no real effect, 22 tasks × 4 samples", () => {
  // Base and candidate share each task's pass probability (0.05, 0.5 or 0.95): no effect.
  const datasets = 2000;
  const tasks = 22;
  const samples = 4;
  const levels = [0.05, 0.5, 0.95];
  const rng = createRng(202);
  let barCleared = 0;
  let oldMeetsPass = 0;
  let signRejects = 0;
  let permRejects = 0;
  for (let d = 0; d < datasets; d++) {
    const pairs: { baseline: number; candidate: number }[] = [];
    let baseTotal = 0;
    let candTotal = 0;
    let wins = 0;
    let losses = 0;
    for (let t = 0; t < tasks; t++) {
      const p = draw(rng, levels);
      const b = binomial(rng, samples, p);
      const c = binomial(rng, samples, p);
      baseTotal += b;
      candTotal += c;
      if (c > b) wins += 1;
      else if (b > c) losses += 1;
      pairs.push({ baseline: b / samples, candidate: c / samples });
    }
    const paired = pairedTaskBootstrap(pairs, { seed: d, resamples: 2000 })!;
    // Bar: lower bound of the relative-gain interval at least +10%. Tokens are equal in this simulation.
    if (paired.relativeGain && paired.relativeGain.low >= 0.1) barCleared += 1;
    // harnesskit's old rule: adapted beats base by at least 10% relative, no interval.
    if (baseTotal > 0 && candTotal / baseTotal - 1 >= 0.1) oldMeetsPass += 1;
    if (signTestP(wins, losses) < 0.05) signRejects += 1;
    if (signFlipPermutationP(pairs.map((x) => x.candidate - x.baseline)).p < 0.05) permRejects += 1;
  }
  const barRate = barCleared / datasets;
  const oldRate = oldMeetsPass / datasets;
  const signRate = signRejects / datasets;
  const permRate = permRejects / datasets;
  console.log(
    `# no effect 22x4: bar cleared ${(barRate * 100).toFixed(2)}%, old point-estimate rule ${(oldRate * 100).toFixed(1)}%, sign test rejects ${(signRate * 100).toFixed(2)}%, permutation test rejects ${(permRate * 100).toFixed(2)}% (${datasets} datasets)`,
  );

  it("the relative-gain bar (lower bound ≥ 10%) clears at most 5% of the time", () => {
    assert.ok(barRate <= 0.05, `rate ${barRate}`);
  });
  it("the sign test rejects at most 5% of the time", () => {
    assert.ok(signRate <= 0.05, `rate ${signRate}`);
  });
  it("the sign-flip permutation test rejects at most 5% of the time", () => {
    assert.ok(permRate <= 0.05, `rate ${permRate}`);
  });
  it("the old point-estimate rule clears far more often", () => {
    assert.ok(oldRate > 0.1, `rate ${oldRate}`);
  });
});

describe("simulation: real effect with repeats, 22 tasks × 8 samples, +25% relative", () => {
  // Each task's base pass probability is uniform on [0.2, 0.8]; the candidate's is 1.25 times it.
  const datasets = 1000;
  const tasks = 22;
  const samples = 8;
  const rng = createRng(404);
  let sign = 0;
  let perm = 0;
  for (let d = 0; d < datasets; d++) {
    const diffs: number[] = [];
    let wins = 0;
    let losses = 0;
    for (let t = 0; t < tasks; t++) {
      const p = 0.2 + 0.6 * rng.next();
      const b = binomial(rng, samples, p);
      const c = binomial(rng, samples, Math.min(1, p * 1.25));
      if (c > b) wins += 1;
      else if (b > c) losses += 1;
      diffs.push((c - b) / samples);
    }
    if (signTestP(wins, losses) < 0.05 && wins > losses) sign += 1;
    if (signFlipPermutationP(diffs).p < 0.05 && diffs.reduce((a, x) => a + x, 0) > 0) perm += 1;
  }
  console.log(`# power 22x8, +25%: sign test ${((sign / datasets) * 100).toFixed(1)}%, permutation ${((perm / datasets) * 100).toFixed(1)}%`);
  it("the permutation test finds a real effect more often than the sign test", () => {
    assert.ok(perm > sign, `permutation ${perm}, sign ${sign}`);
  });
});

describe("simulation: three candidates, no real effect, Holm", () => {
  const datasets = 4000;
  const tasks = 60;
  const candidates = 3;
  const rng = createRng(303);
  let anyRaw = 0;
  let anyHolm = 0;
  for (let d = 0; d < datasets; d++) {
    const base: boolean[] = [];
    const probs: number[] = [];
    for (let t = 0; t < tasks; t++) {
      probs.push(draw(rng, [0.2, 0.5, 0.8]));
      base.push(rng.next() < probs[t]);
    }
    const ps: number[] = [];
    for (let c = 0; c < candidates; c++) {
      let wins = 0;
      let losses = 0;
      for (let t = 0; t < tasks; t++) {
        const pass = rng.next() < probs[t];
        if (pass && !base[t]) wins += 1;
        else if (!pass && base[t]) losses += 1;
      }
      ps.push(signTestP(wins, losses));
    }
    if (ps.some((p) => p < 0.05)) anyRaw += 1;
    if (holm(ps).some((p) => p < 0.05)) anyHolm += 1;
  }
  console.log(
    `# family-wise false "holds", 3 candidates: unadjusted ${((anyRaw / datasets) * 100).toFixed(1)}%, Holm ${((anyHolm / datasets) * 100).toFixed(1)}%`,
  );
  it("Holm keeps the family-wise false positive rate at or below 5%", () => {
    assert.ok(anyHolm / datasets <= 0.05, `rate ${anyHolm / datasets}`);
  });
});
