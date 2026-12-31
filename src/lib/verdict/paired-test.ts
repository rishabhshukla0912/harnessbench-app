/**
 * Exact paired tests and multiplicity handling. No dependencies.
 *
 * Every comparison runs the same tasks on each side, so it is paired. Tasks that
 * come out the same on both sides say nothing about which side is better. Only
 * the tasks where the sides disagree carry evidence.
 */

export const ALPHA = 0.05;

/** P(X ≤ k) for X ~ Binomial(n, 0.5). Exact, by summing log-space terms. */
export function binomialCdfHalf(k: number, n: number): number {
  if (n <= 0) return 1;
  if (k < 0) return 0;
  if (k >= n) return 1;
  let total = 0;
  let logChoose = 0; // log C(n, 0)
  const logHalfN = n * Math.log(0.5);
  for (let i = 0; i <= k; i++) {
    if (i > 0) logChoose += Math.log(n - i + 1) - Math.log(i);
    total += Math.exp(logChoose + logHalfN);
  }
  return Math.min(1, total);
}

/**
 * Two-sided exact sign test on the disagreeing tasks: the same p-value as SciPy's
 * `binomtest(wins, wins + losses, 0.5)`. With one attempt per task this is the
 * exact McNemar test. `wins` and `losses` are the tasks each side did better on.
 */
export function signTestP(wins: number, losses: number): number {
  const n = wins + losses;
  if (n === 0) return 1;
  return Math.min(1, 2 * binomialCdfHalf(Math.min(wins, losses), n));
}

/** Exact McNemar test from the two discordant counts of a 2×2 paired table. Same as `signTestP`. */
export function mcnemarExactP(onlyCandidatePassed: number, onlyBaselinePassed: number): number {
  return signTestP(onlyCandidatePassed, onlyBaselinePassed);
}

/**
 * Holm step-down adjustment. Returns adjusted p-values in the input order.
 * Rejecting where the adjusted p is below alpha controls the family-wise error rate.
 */
export function holm(pValues: number[]): number[] {
  const m = pValues.length;
  const order = pValues
    .map((p, index) => ({ p, index }))
    .sort((a, b) => a.p - b.p || a.index - b.index);
  const adjusted = new Array<number>(m);
  let running = 0;
  order.forEach(({ p, index }, rank) => {
    running = Math.max(running, Math.min(1, (m - rank) * p));
    adjusted[index] = running;
  });
  return adjusted;
}

/**
 * How many more disagreeing tasks it would take for the result to clear `alpha`,
 * if new disagreements split the way the current ones do. A heuristic, not a power
 * calculation. Null when there is no leader, or when no realistic number of tasks would do it.
 */
export function moreDisagreementsNeeded(
  wins: number,
  losses: number,
  alpha = ALPHA,
  cap = 1000,
): number | null {
  const lead = Math.max(wins, losses);
  const trail = Math.min(wins, losses);
  if (lead === trail) return null;
  if (signTestP(wins, losses) < alpha) return 0;
  const share = lead / (lead + trail);
  for (let extra = 1; extra <= cap; extra++) {
    const total = lead + trail + extra;
    const newLead = Math.max(lead, Math.round(total * share));
    const newTrail = total - newLead;
    if (signTestP(newLead, newTrail) < alpha) return extra;
  }
  return null;
}

/** Fewest disagreeing tasks that can ever clear `alpha`: all of them must favor one side. */
export function minimumDisagreements(alpha = ALPHA): number {
  for (let n = 1; n < 64; n++) if (signTestP(n, 0) < alpha) return n;
  return 64;
}

/** Wilson score interval for a pass rate over independent attempts. Still exported; the verdict engine reports task-level bootstrap intervals instead. */
export function wilson(successes: number, n: number, z = 1.959964): { low: number; high: number } {
  if (n <= 0) return { low: 0, high: 1 };
  const p = successes / n;
  const z2 = z * z;
  const centre = p + z2 / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  const denom = 1 + z2 / n;
  return {
    low: Math.max(0, (centre - margin) / denom),
    high: Math.min(1, (centre + margin) / denom),
  };
}

export function formatP(p: number): string {
  if (p < 0.001) return "p < 0.001";
  if (p >= 0.995) return "p = 1.00";
  return `p = ${p < 0.01 ? p.toFixed(3) : p.toFixed(2)}`;
}

/** Differences closer to zero than this count as ties. */
const TIE_TOLERANCE = 1e-12;
/** Above this many distinct partial sums the exact distribution falls back to Monte Carlo. */
export const EXACT_MAX_STATES = 1 << 20;
export const PERMUTATION_RESAMPLES = 20000;

export type PermutationResult = {
  p: number;
  /** "exact" sums the whole sign-flip distribution; "monte-carlo" samples it (seeded, +1 correction). */
  method: "exact" | "monte-carlo";
  nonZero: number;
};

/**
 * Two-sided sign-flip permutation test on per-task paired differences (candidate − baseline).
 * Under no effect, the sign of each non-zero difference is a fair coin. Statistic: |sum of differences|.
 *
 * The exact distribution is built by dynamic programming over partial sums, so it stays exact for
 * hundreds of tasks whenever the differences are rates over a few repeats. With only ±1 differences
 * (one attempt per task) it equals the exact sign test, that is, exact McNemar.
 * agent-evaluation-methodology's `paired.py` implements the same procedure; the shared fixture in
 * src/lib/verdict/golden/permutation.json pins both.
 */
export function signFlipPermutationP(
  differences: number[],
  options: { seed?: number; resamples?: number; next?: () => number } = {},
): PermutationResult {
  const nonZero = differences.filter((d) => Math.abs(d) > TIE_TOLERANCE);
  const m = nonZero.length;
  if (m === 0) return { p: 1, method: "exact", nonZero: 0 };
  const observed = Math.abs(nonZero.reduce((a, b) => a + b, 0));
  const key = (x: number) => Math.round(x * 1e9);

  let dist = new Map<number, { sum: number; mass: number }>([[0, { sum: 0, mass: 1 }]]);
  let exact = true;
  for (const d of nonZero) {
    const nextDist = new Map<number, { sum: number; mass: number }>();
    for (const { sum, mass } of dist.values()) {
      for (const s of [sum + d, sum - d]) {
        const k = key(s);
        const entry = nextDist.get(k);
        if (entry) entry.mass += mass / 2;
        else nextDist.set(k, { sum: s, mass: mass / 2 });
      }
    }
    dist = nextDist;
    if (dist.size > EXACT_MAX_STATES) {
      exact = false;
      break;
    }
  }
  if (exact) {
    let p = 0;
    for (const { sum, mass } of dist.values()) if (Math.abs(sum) >= observed - 1e-9) p += mass;
    return { p: Math.min(1, p), method: "exact", nonZero: m };
  }
  const resamples = options.resamples ?? PERMUTATION_RESAMPLES;
  const next = options.next ?? (() => Math.random());
  let extreme = 0;
  for (let r = 0; r < resamples; r++) {
    let s = 0;
    for (const d of nonZero) s += next() < 0.5 ? d : -d;
    if (Math.abs(s) >= observed - 1e-9) extreme += 1;
  }
  return { p: (extreme + 1) / (resamples + 1), method: "monte-carlo", nonZero: m };
}
