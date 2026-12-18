/**
 * Power by simulation: how often would this verdict call a real gain of a given size?
 *
 * Each draw makes a fresh suite: every task gets a baseline pass probability, uniform between
 * `baseRate.low` and `baseRate.high`; the candidate's is that times (1 + gain), capped at 1. Each
 * side runs `samples` attempts per task. The draw goes through `verdict()` itself, so the answer
 * reflects the real decision rule: the paired test at `alpha`, and the bar when one is given.
 * A planning aid: real tasks are not uniform, and gains are rarely proportional.
 */

import { createRng, type Rng } from "./rng.ts";
import { verdict, type AttemptResult, type Bar } from "./verdict.ts";

export type PowerOptions = {
  tasks: number;
  samples: number;
  /** Relative gain of the candidate: 0.10 means +10%. */
  gain: number;
  baseRate?: { low: number; high: number };
  draws?: number;
  seed?: number;
  alpha?: number;
  bar?: Bar;
  /** Bootstrap resamples per draw (at least 2000); only the bar reads the interval. */
  resamples?: number;
};

export type PowerResult = {
  tasks: number;
  samples: number;
  gain: number;
  baseRate: { low: number; high: number };
  draws: number;
  seed: number;
  alpha: number;
  /** Share of draws where the candidate leads and the paired test is significant. */
  significant: number;
  /** Share of draws that clear the bar. Null when no bar was given. */
  barCleared: number | null;
  /** Share of draws where the baseline is significantly better: the wrong call. */
  wrongDirection: number;
};

function binomial(rng: Rng, n: number, p: number): number {
  let k = 0;
  for (let i = 0; i < n; i++) if (rng.next() < p) k += 1;
  return k;
}

export function simulatePower(options: PowerOptions): PowerResult {
  const { tasks, samples, gain } = options;
  if (!Number.isInteger(tasks) || tasks < 1) throw new Error("tasks must be a positive integer");
  if (!Number.isInteger(samples) || samples < 1) throw new Error("samples must be a positive integer");
  const baseRate = options.baseRate ?? { low: 0.2, high: 0.8 };
  const draws = options.draws ?? 500;
  const seed = options.seed ?? 20261205;
  const alpha = options.alpha ?? 0.05;
  if (!(Number.isFinite(gain) && gain > -1)) throw new Error(`gain must be above -1 (-100%), got ${gain}`);
  if (!(alpha > 0 && alpha < 1)) throw new Error(`alpha must be between 0 and 1, got ${alpha}`);
  const rng = createRng(seed);
  let significant = 0;
  let cleared = 0;
  let wrong = 0;
  for (let d = 0; d < draws; d++) {
    const results: AttemptResult[] = [];
    for (let t = 0; t < tasks; t++) {
      const p = baseRate.low + (baseRate.high - baseRate.low) * rng.next();
      const q = Math.min(1, p * (1 + gain));
      const b = binomial(rng, samples, p);
      const c = binomial(rng, samples, q);
      for (let s = 0; s < samples; s++) {
        results.push({ task: `t${t}`, harness: "base", passed: s < b, tokens: 1 });
        results.push({ task: `t${t}`, harness: "candidate", passed: s < c, tokens: 1 });
      }
    }
    const v = verdict({
      results,
      baseline: "base",
      alpha,
      seed: d,
      resamples: options.resamples ?? 2000,
      ...(options.bar ? { bar: options.bar } : {}),
    });
    const c = v.comparisons[0];
    if (c.significant && c.leader === "candidate") significant += 1;
    if (c.significant && c.leader === "baseline") wrong += 1;
    if (c.bar?.cleared) cleared += 1;
  }
  return {
    tasks,
    samples,
    gain,
    baseRate,
    draws,
    seed,
    alpha,
    significant: significant / draws,
    barCleared: options.bar ? cleared / draws : null,
    wrongDirection: wrong / draws,
  };
}
