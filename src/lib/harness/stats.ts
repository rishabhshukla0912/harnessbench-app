/**
 * Small-sample statistics for paired harness comparisons. No dependencies.
 *
 * Every experiment runs the same tasks on each harness, so the comparison is
 * paired. Tasks that pass on both or fail on both say nothing about which
 * harness is better. Only the tasks where the harnesses disagree carry evidence.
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
 * Two-sided exact sign test on the disagreeing tasks.
 * With one attempt per task this is the exact McNemar test.
 * `wins` and `losses` are the tasks each harness did better on.
 */
export function signTestP(wins: number, losses: number): number {
  const n = wins + losses;
  if (n === 0) return 1;
  return Math.min(1, 2 * binomialCdfHalf(Math.min(wins, losses), n));
}

/** Wilson score interval for a pass rate. 95% by default. */
export function wilson(successes: number, n: number, z = 1.959964): { low: number; high: number } {
  if (n <= 0) return { low: 0, high: 1 };
  const p = successes / n;
  const z2 = z * z;
  const centre = p + z2 / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  const denom = 1 + z2 / n;
  return { low: Math.max(0, (centre - margin) / denom), high: Math.min(1, (centre + margin) / denom) };
}

/**
 * How many more disagreeing tasks it would take for the result to clear `alpha`,
 * if new disagreements split the way the current ones do.
 * Null when there is no leader, or when no realistic number of tasks would do it.
 */
export function moreDisagreementsNeeded(wins: number, losses: number, alpha = ALPHA, cap = 1000): number | null {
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

export function formatP(p: number): string {
  if (p < 0.001) return "p < 0.001";
  if (p >= 0.995) return "p = 1.00";
  return `p = ${p < 0.01 ? p.toFixed(3) : p.toFixed(2)}`;
}
