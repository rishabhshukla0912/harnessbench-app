/**
 * The verdict: one call that turns per-attempt pass/fail results for two or more
 * harnesses (or models, or adapters) into a paired comparison against a baseline.
 * Pure function, JSON in and JSON out, no dependencies.
 */

import {
  pairedTaskBootstrap,
  taskBootstrap,
  DEFAULT_LEVEL,
  DEFAULT_RESAMPLES,
  DEFAULT_SEED,
  type Interval,
  type IntervalMethod,
} from "./bootstrap.ts";
import { ALPHA, holm, moreDisagreementsNeeded, signFlipPermutationP, signTestP } from "./paired-test.ts";
import { createRng } from "./rng.ts";

export const VERDICT_KIND = "harnessbench-verdict";
export const VERDICT_INPUT_KIND = "harnessbench-verdict-input";
export const ENGINE_VERSION = "1.1.0";

/** One attempt of one task by one harness. */
export type AttemptResult = {
  task: string;
  harness: string;
  passed: boolean;
  tokens?: number;
  costUsd?: number;
};

/** Optional decision rule, for example harnesskit's "clears the bar". */
export type Bar = {
  /** The lower bound of the relative-gain interval must be at least this (0.10 means +10%). */
  minRelativeGain: number;
  /** Also require mean tokens per attempt not higher than the baseline. Default true. */
  tokensNotHigher?: boolean;
};

export type VerdictOptions = {
  /** Harness id of the baseline. Default: the first harness in `harnesses`, or in the results. */
  baseline?: string;
  /** Display order. Default: order of first appearance in the results. */
  harnesses?: string[];
  alpha?: number;
  level?: number;
  resamples?: number;
  seed?: number;
  method?: IntervalMethod;
  bar?: Bar;
  /**
   * Which comparisons to make. "baseline" (default): each candidate against the baseline, Holm across
   * those. "all": every pair of harnesses, Holm across all of them, so the conclusion does not depend
   * on which harness was picked as the baseline. In each comparison, `baseline` is the earlier harness.
   */
  pairs?: "baseline" | "all";
};

export type VerdictInput = VerdictOptions & {
  kind?: typeof VERDICT_INPUT_KIND;
  version?: 1;
  results: AttemptResult[];
};

export type HarnessSummary = {
  harness: string;
  tasks: number;
  attempts: number;
  successes: number;
  /** Mean over tasks of each task's pass rate. Equals passes / attempts when every task has the same number of attempts. */
  passRate: number;
  /** Task-level bootstrap interval for `passRate`. */
  interval: Interval | null;
  meanTokens: number | null;
  meanCostUsd: number | null;
};

export type BarResult = {
  minRelativeGain: number;
  tokensNotHigher: boolean;
  cleared: boolean;
  reason: string;
};

export type Comparison = {
  baseline: string;
  candidate: string;
  /** Tasks with attempts on both sides. Only these are compared. */
  tasks: number;
  candidateBetter: number;
  baselineBetter: number;
  same: number;
  /**
   * Exact McNemar with one attempt per task. With repeats, a sign-flip permutation test on the
   * per-task differences in pass rate, so a task that moves from 0/4 to 4/4 counts for more than
   * one that moves from 2/4 to 3/4. Both are the same test: with ±1 differences they agree exactly.
   */
  method: "mcnemar" | "permutation";
  p: number;
  /** Holm-adjusted when there is more than one comparison, otherwise equal to `p`. */
  pAdjusted: number;
  significant: boolean;
  leader: "baseline" | "candidate" | null;
  /** More disagreeing tasks, split the same way, before the unadjusted p < alpha. A heuristic. */
  moreNeeded: number | null;
  /** Candidate minus baseline mean per-task pass rate, paired task-level bootstrap. */
  difference: Interval | null;
  /** Candidate / baseline − 1. Null when the baseline mean is zero. `high` can be Infinity (null in JSON). */
  relativeGain: Interval | null;
  tokens: { baseline: number; candidate: number; higher: boolean } | null;
  bar: BarResult | null;
};

export type Verdict = {
  kind: typeof VERDICT_KIND;
  version: 1;
  engine: string;
  alpha: number;
  level: number;
  resamples: number;
  seed: number;
  intervalMethod: IntervalMethod;
  baseline: string;
  harnesses: HarnessSummary[];
  comparisons: Comparison[];
  multiplicity: { method: "holm" | "none"; comparisons: number; pairs: "baseline" | "all" };
  /** Tasks missing on some harness. They are left out of the comparisons with that harness, never scored as 0. */
  unmatchedTasks: { harness: string; missing: string[] }[];
  notes: string[];
};

type TaskStats = {
  n: number;
  c: number;
  tokens: number;
  tokenN: number;
  cost: number;
  costN: number;
};

function collect(results: AttemptResult[]): {
  harnesses: string[];
  byHarness: Map<string, Map<string, TaskStats>>;
  tasks: string[];
} {
  const byHarness = new Map<string, Map<string, TaskStats>>();
  const harnesses: string[] = [];
  const tasks: string[] = [];
  const seenTask = new Set<string>();
  for (const result of results) {
    if (
      typeof result.task !== "string" ||
      typeof result.harness !== "string" ||
      typeof result.passed !== "boolean"
    ) {
      throw new Error("every result needs a string task, a string harness and a boolean passed");
    }
    let map = byHarness.get(result.harness);
    if (!map) {
      map = new Map();
      byHarness.set(result.harness, map);
      harnesses.push(result.harness);
    }
    if (!seenTask.has(result.task)) {
      seenTask.add(result.task);
      tasks.push(result.task);
    }
    const stats = map.get(result.task) ?? { n: 0, c: 0, tokens: 0, tokenN: 0, cost: 0, costN: 0 };
    stats.n += 1;
    if (result.passed) stats.c += 1;
    if (typeof result.tokens === "number" && Number.isFinite(result.tokens)) {
      stats.tokens += result.tokens;
      stats.tokenN += 1;
    }
    if (typeof result.costUsd === "number" && Number.isFinite(result.costUsd)) {
      stats.cost += result.costUsd;
      stats.costN += 1;
    }
    map.set(result.task, stats);
  }
  return { harnesses, byHarness, tasks };
}

function meanTokens(map: Map<string, TaskStats>, taskIds?: Set<string>): number | null {
  let sum = 0;
  let n = 0;
  let attempts = 0;
  for (const [task, stats] of map) {
    if (taskIds && !taskIds.has(task)) continue;
    sum += stats.tokens;
    n += stats.tokenN;
    attempts += stats.n;
  }
  return n && n === attempts ? sum / n : null;
}

/** Compute the verdict. Throws on malformed input. */
export function verdict(input: VerdictInput): Verdict {
  if (!input || !Array.isArray(input.results)) throw new Error("input needs a results array");
  const alpha = input.alpha ?? ALPHA;
  // A p-value is compared against alpha, so anything outside (0, 1) turns every result
  // significant or none: alpha 2 called p = 0.50 "unlikely to be chance".
  if (!(alpha > 0 && alpha < 1)) throw new Error(`alpha must be between 0 and 1, got ${alpha}`);
  // A relative gain is never below -100%, so a bar at or under -1 always clears.
  if (input.bar && !(Number.isFinite(input.bar.minRelativeGain) && input.bar.minRelativeGain > -1))
    throw new Error(`minRelativeGain must be above -1 (-100%), got ${input.bar.minRelativeGain}`);
  const level = input.level ?? DEFAULT_LEVEL;
  const resamples = input.resamples ?? DEFAULT_RESAMPLES;
  const seed = input.seed ?? DEFAULT_SEED;
  const method = input.method ?? "expanded-percentile";
  const boot = { resamples, seed, level, method };
  const { harnesses: seen, byHarness, tasks: allTasks } = collect(input.results);
  const order = input.harnesses?.length ? input.harnesses : seen;
  for (const id of order) if (!byHarness.has(id)) throw new Error(`harness "${id}" has no results`);
  for (const id of seen)
    if (!order.includes(id))
      throw new Error(`harness "${id}" has results but is not listed in harnesses`);
  if (order.length < 1) throw new Error("no results");
  const baseline = input.baseline ?? order[0];
  if (!byHarness.has(baseline)) throw new Error(`baseline "${baseline}" has no results`);
  const candidates = order.filter((id) => id !== baseline);
  const notes: string[] = [];

  const summaries: HarnessSummary[] = [baseline, ...candidates].map((harness) => {
    const map = byHarness.get(harness)!;
    const rates = [...map.values()].map((stats) => stats.c / stats.n);
    let attempts = 0;
    let successes = 0;
    let cost = 0;
    let costN = 0;
    for (const stats of map.values()) {
      attempts += stats.n;
      successes += stats.c;
      cost += stats.cost;
      costN += stats.costN;
    }
    const interval = taskBootstrap(rates, boot);
    return {
      harness,
      tasks: map.size,
      attempts,
      successes,
      passRate: interval ? interval.estimate : 0,
      interval,
      meanTokens: meanTokens(map),
      meanCostUsd: costN && costN === attempts ? cost / costN : null,
    };
  });

  const unmatchedTasks = [baseline, ...candidates]
    .map((harness) => ({
      harness,
      missing: allTasks.filter((task) => !byHarness.get(harness)!.has(task)),
    }))
    .filter((entry) => entry.missing.length);
  if (unmatchedTasks.length)
    notes.push(
      "Some tasks are missing on some harnesses. Each comparison uses only the tasks both sides ran.",
    );

  const pairsMode = input.pairs ?? "baseline";
  if (pairsMode !== "baseline" && pairsMode !== "all") throw new Error(`pairs must be "baseline" or "all"`);
  const ranked = [baseline, ...candidates];
  const pairList: [string, string][] =
    pairsMode === "all"
      ? ranked.flatMap((left, i) => ranked.slice(i + 1).map((right) => [left, right] as [string, string]))
      : candidates.map((candidate) => [baseline, candidate] as [string, string]);
  const raw = pairList.map(([base, candidate]) => {
    const baseMap = byHarness.get(base)!;
    const candMap = byHarness.get(candidate)!;
    const shared = [...baseMap.keys()].filter((task) => candMap.has(task));
    let candidateBetter = 0;
    let baselineBetter = 0;
    let repeated = false;
    const pairs = shared.map((task) => {
      const b = baseMap.get(task)!;
      const c = candMap.get(task)!;
      if (b.n > 1 || c.n > 1) repeated = true;
      const pair = { baseline: b.c / b.n, candidate: c.c / c.n };
      if (pair.candidate > pair.baseline) candidateBetter += 1;
      else if (pair.baseline > pair.candidate) baselineBetter += 1;
      return pair;
    });
    const p = repeated
      ? signFlipPermutationP(
          pairs.map((pair) => pair.candidate - pair.baseline),
          { next: createRng(seed).next },
        ).p
      : signTestP(candidateBetter, baselineBetter);
    const paired = pairedTaskBootstrap(pairs, boot);
    const sharedSet = new Set(shared);
    const bt = meanTokens(baseMap, sharedSet);
    const ct = meanTokens(candMap, sharedSet);
    const tokens =
      bt != null && ct != null ? { baseline: bt, candidate: ct, higher: ct > bt } : null;
    return { base, candidate, shared, candidateBetter, baselineBetter, repeated, p, paired, tokens };
  });

  const adjust = raw.length > 1;
  const adjusted = adjust ? holm(raw.map((item) => item.p)) : raw.map((item) => item.p);
  if (adjust)
    notes.push(
      pairsMode === "all"
        ? `Holm adjustment across all ${raw.length} pairs of harnesses. "significant" uses the adjusted p.`
        : `Holm adjustment across ${raw.length} comparisons with the baseline. "significant" uses the adjusted p.`,
    );
  if (pairsMode === "baseline" && candidates.length > 1)
    notes.push(
      "Only comparisons with the baseline are made, so a result can change with the choice of baseline. Use pairs \"all\" to compare every pair.",
    );

  const comparisons: Comparison[] = raw.map((item, index) => {
    const pAdjusted = adjusted[index];
    const relativeGain = item.paired?.relativeGain ?? null;
    let bar: BarResult | null = null;
    if (input.bar) {
      const tokensNotHigher = input.bar.tokensNotHigher ?? true;
      const reasons: string[] = [];
      let cleared = true;
      if (!relativeGain) {
        cleared = false;
        reasons.push("relative gain is undefined because the baseline passed nothing");
      } else if (relativeGain.low < input.bar.minRelativeGain) {
        cleared = false;
        reasons.push(
          `lower bound of the relative gain is ${(relativeGain.low * 100).toFixed(1)}%, below ${(input.bar.minRelativeGain * 100).toFixed(1)}%`,
        );
      }
      if (tokensNotHigher) {
        if (!item.tokens) {
          cleared = false;
          reasons.push("tokens were not reported for every attempt");
        } else if (item.tokens.higher) {
          cleared = false;
          reasons.push("the candidate uses more tokens per attempt");
        }
      }
      bar = {
        minRelativeGain: input.bar.minRelativeGain,
        tokensNotHigher,
        cleared,
        reason: cleared
          ? `lower bound of the relative gain is ${(relativeGain!.low * 100).toFixed(1)}%, at least ${(input.bar.minRelativeGain * 100).toFixed(1)}%${tokensNotHigher ? ", and tokens are not higher" : ""}`
          : reasons.join("; "),
      };
    }
    return {
      baseline: item.base,
      candidate: item.candidate,
      tasks: item.shared.length,
      candidateBetter: item.candidateBetter,
      baselineBetter: item.baselineBetter,
      same: item.shared.length - item.candidateBetter - item.baselineBetter,
      method: item.repeated ? "permutation" : "mcnemar",
      p: item.p,
      pAdjusted,
      significant: pAdjusted < alpha,
      leader:
        item.candidateBetter > item.baselineBetter
          ? "candidate"
          : item.baselineBetter > item.candidateBetter
            ? "baseline"
            : null,
      moreNeeded: moreDisagreementsNeeded(item.candidateBetter, item.baselineBetter, alpha),
      difference: item.paired?.difference ?? null,
      relativeGain,
      tokens: item.tokens,
      bar,
    };
  });

  if (comparisons.some((comparison) => comparison.method === "permutation")) {
    notes.push(
      "With repeats, each task counts once, by its difference in pass rate. The p-value is a two-sided sign-flip permutation test on those differences. Tasks with no difference carry no weight.",
    );
  }
  notes.push("The verdict covers the tasks in the input only.");

  return {
    kind: VERDICT_KIND,
    version: 1,
    engine: ENGINE_VERSION,
    alpha,
    level,
    resamples,
    seed,
    intervalMethod: method,
    baseline,
    harnesses: summaries,
    comparisons,
    multiplicity: { method: adjust ? "holm" : "none", comparisons: raw.length, pairs: pairsMode },
    unmatchedTasks,
    notes,
  };
}
