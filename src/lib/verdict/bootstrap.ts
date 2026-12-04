/**
 * Task-level bootstrap intervals. No dependencies.
 *
 * Repeats of one task are not independent, so the unit of resampling is the task:
 * each task contributes its pass rate (passes / attempts), tasks are drawn with
 * replacement, and the statistic is the mean over tasks.
 *
 * The default interval is Hesterberg's expanded percentile interval
 * (Hesterberg, "What Teachers Should Know about the Bootstrap", arXiv:1411.5279, §5.3):
 * the percentile interval read at α′/2 = Φ(−√(n/(n−1)) · t_{α/2, n−1}) instead of α/2,
 * where n is the number of tasks. The plain percentile interval under-covers with
 * few tasks. simulation.test.ts prints both coverages for 10 tasks × 5 repeats.
 */

import { normalCdf, studentTQuantile } from "./distributions.ts";
import { createRng } from "./rng.ts";

export const MIN_RESAMPLES = 2000;
export const DEFAULT_RESAMPLES = 2000;
export const DEFAULT_SEED = 20261205;
export const DEFAULT_LEVEL = 0.95;

export type IntervalMethod = "expanded-percentile" | "percentile";

export type BootstrapOptions = {
  /** At least 2000. Default 2000. */
  resamples?: number;
  /** Unsigned 32-bit integer. Recorded in the output. */
  seed?: number;
  /** Confidence level, default 0.95. */
  level?: number;
  method?: IntervalMethod;
};

export type Interval = {
  estimate: number;
  low: number;
  high: number;
  level: number;
  method: IntervalMethod;
  resamples: number;
  seed: number;
  /** Number of tasks resampled. */
  tasks: number;
};

type Resolved = Required<BootstrapOptions>;

function resolve(options: BootstrapOptions = {}): Resolved {
  const resolved = {
    resamples: options.resamples ?? DEFAULT_RESAMPLES,
    seed: options.seed ?? DEFAULT_SEED,
    level: options.level ?? DEFAULT_LEVEL,
    method: options.method ?? "expanded-percentile",
  };
  if (!Number.isInteger(resolved.resamples) || resolved.resamples < MIN_RESAMPLES) {
    throw new Error(
      `resamples must be an integer of at least ${MIN_RESAMPLES}, got ${resolved.resamples}`,
    );
  }
  if (!(resolved.level > 0 && resolved.level < 1))
    throw new Error(`level must be between 0 and 1, got ${resolved.level}`);
  return resolved;
}

/** Linear-interpolation quantile of sorted values (type 7, NumPy's default). */
export function quantileSorted(sorted: ArrayLike<number>, q: number): number {
  const n = sorted.length;
  if (!n) return Number.NaN;
  const h = (n - 1) * q;
  const lo = Math.floor(h);
  const hi = Math.min(n - 1, lo + 1);
  if (h === lo || sorted[hi] === sorted[lo]) return sorted[lo];
  if (sorted[hi] === Infinity) return Infinity;
  return sorted[lo] + (h - lo) * (sorted[hi] - sorted[lo]);
}

/** Tail probability on each side for a given level, method and number of tasks. */
export function tailProbability(level: number, method: IntervalMethod, tasks: number): number {
  const alpha = 1 - level;
  if (method === "percentile" || tasks < 2) return alpha / 2;
  const t = studentTQuantile(1 - alpha / 2, tasks - 1);
  return normalCdf(-Math.sqrt(tasks / (tasks - 1)) * t);
}

function mean(values: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < values.length; i++) sum += values[i];
  return values.length ? sum / values.length : Number.NaN;
}

/**
 * Interval for the mean per-task pass rate. `rates[i]` is task i's pass rate.
 * Returns null with no tasks. With one task the interval is the single value.
 */
export function taskBootstrap(rates: number[], options?: BootstrapOptions): Interval | null {
  const o = resolve(options);
  const n = rates.length;
  if (!n) return null;
  const estimate = mean(rates);
  if (n === 1)
    return {
      estimate,
      low: estimate,
      high: estimate,
      level: o.level,
      method: o.method,
      resamples: o.resamples,
      seed: o.seed,
      tasks: n,
    };
  const rng = createRng(o.seed);
  const means = new Float64Array(o.resamples);
  for (let b = 0; b < o.resamples; b++) {
    let sum = 0;
    for (let i = 0; i < n; i++) sum += rates[rng.int(n)];
    means[b] = sum / n;
  }
  means.sort();
  const tail = tailProbability(o.level, o.method, n);
  return {
    estimate,
    low: quantileSorted(means, tail),
    high: quantileSorted(means, 1 - tail),
    level: o.level,
    method: o.method,
    resamples: o.resamples,
    seed: o.seed,
    tasks: n,
  };
}

export type PairedRates = { baseline: number; candidate: number };

export type PairedInterval = {
  /** Candidate mean minus baseline mean, over shared tasks. */
  difference: Interval;
  /**
   * Candidate mean / baseline mean − 1. Null when the baseline mean is 0 in the data.
   * A resample whose baseline passed nothing counts as +Infinity (or 0 when the
   * candidate also passed nothing), so `high` can be Infinity (null in JSON).
   */
  relativeGain: Interval | null;
};

/**
 * Paired task-level bootstrap: the same tasks are drawn for both sides in each resample.
 * Gives intervals for the difference and the relative gain in mean per-task pass rate.
 */
export function pairedTaskBootstrap(
  pairs: PairedRates[],
  options?: BootstrapOptions,
): PairedInterval | null {
  const o = resolve(options);
  const n = pairs.length;
  if (!n) return null;
  const base = mean(pairs.map((pair) => pair.baseline));
  const cand = mean(pairs.map((pair) => pair.candidate));
  const shell = {
    level: o.level,
    method: o.method,
    resamples: o.resamples,
    seed: o.seed,
    tasks: n,
  };
  const diffEstimate = cand - base;
  const relEstimate = base > 0 ? cand / base - 1 : null;
  if (n === 1) {
    return {
      difference: { estimate: diffEstimate, low: diffEstimate, high: diffEstimate, ...shell },
      relativeGain:
        relEstimate == null
          ? null
          : { estimate: relEstimate, low: relEstimate, high: relEstimate, ...shell },
    };
  }
  const rng = createRng(o.seed);
  const diffs = new Float64Array(o.resamples);
  const rels = new Float64Array(o.resamples);
  for (let b = 0; b < o.resamples; b++) {
    let sb = 0;
    let sc = 0;
    for (let i = 0; i < n; i++) {
      const pair = pairs[rng.int(n)];
      sb += pair.baseline;
      sc += pair.candidate;
    }
    diffs[b] = (sc - sb) / n;
    rels[b] = sb > 0 ? sc / sb - 1 : sc > 0 ? Infinity : 0;
  }
  diffs.sort();
  const tail = tailProbability(o.level, o.method, n);
  const difference = {
    estimate: diffEstimate,
    low: quantileSorted(diffs, tail),
    high: quantileSorted(diffs, 1 - tail),
    ...shell,
  };
  if (relEstimate == null) return { difference, relativeGain: null };
  rels.sort();
  return {
    difference,
    relativeGain: {
      estimate: relEstimate,
      low: quantileSorted(rels, tail),
      high: quantileSorted(rels, 1 - tail),
      ...shell,
    },
  };
}
