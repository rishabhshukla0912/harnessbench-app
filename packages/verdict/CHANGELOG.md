# Changelog

The package version equals the engine version (`ENGINE_VERSION`). It changes whenever an output number can change for the same input and seed.

## 1.1.0 (unreleased)

First npm release.

- Paired test with repeats is a two-sided sign-flip permutation test on per-task differences (exact by dynamic programming; seeded Monte Carlo past 2^20 distinct sums). With one attempt per task it is the exact McNemar test.
- Task-level bootstrap intervals (expanded percentile by default), Holm adjustment, optional relative-gain bar.
- `harnessbench-verdict` and `harnessbench-power` command-line tools.

## 1.0.0

Used inside harnessbench-app and vendored by harnesskit. Not published. Used a sign test with repeats.
