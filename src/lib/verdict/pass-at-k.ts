/**
 * Unbiased pass@k (Chen et al. 2021, "Evaluating Large Language Models Trained on Code"):
 * with n samples of which c passed, pass@k = 1 − C(n−c, k) / C(n, k).
 * Computed as 1 − Π_{i=n−c+1..n} (1 − k/i), which stays exact enough for large n.
 * Ported from keel (src/lib/eval/engine.ts:188-203), same estimator.
 */
export function passAtK(n: number, c: number, k: number): number {
  if (!Number.isInteger(n) || !Number.isInteger(c) || !Number.isInteger(k))
    throw new Error("pass@k needs integers");
  if (n < 0 || c < 0 || c > n) throw new Error(`pass@k needs 0 ≤ c ≤ n, got n=${n}, c=${c}`);
  if (k < 1) throw new Error(`pass@k needs k ≥ 1, got ${k}`);
  if (n === 0) return 0;
  if (k > n) throw new Error(`pass@k needs k ≤ n, got k=${k}, n=${n}`);
  if (n - c < k) return 1;
  let product = 1;
  for (let i = n - c + 1; i <= n; i++) product *= 1 - k / i;
  return 1 - product;
}

/** Mean of per-task pass@k over tasks. Each entry is one task's samples and passes. */
export function meanPassAtK(tasks: { n: number; c: number }[], k: number): number | null {
  const usable = tasks.filter((task) => task.n >= k);
  if (!usable.length) return null;
  return usable.reduce((sum, task) => sum + passAtK(task.n, task.c, k), 0) / usable.length;
}
