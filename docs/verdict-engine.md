# Verdict engine

The verdict engine is the one statistics core for HarnessBench and the repos that compare two configs on the same tasks (harnesskit's held-out report, keel's base vs adapter comparison). It lives in `src/lib/verdict/`, has no runtime dependencies, and is a pure function: per-attempt pass/fail results in, a JSON verdict out.

The app's pages and exports call it through `src/lib/harness/metrics.ts`. Other programs can call it two ways:

1. **JSON CLI** (`src/cli/verdict.ts`). Works from a checkout with Node 22.12 or later, or from npm as `harnessbench-verdict` (Node 22 or later), which also ships the engine as a JavaScript import.
2. **TypeScript import** of `src/lib/verdict/index.ts`, for projects that compile TypeScript. Node will not strip types inside `node_modules`, so copy the folder at a pinned commit rather than installing this repo as a dependency.

## What it computes

For each harness:

- **Pass rate**: the mean over tasks of each task's pass rate (passes / attempts for that task). With the same number of attempts per task this equals passes / attempts.
- **Interval**: a seeded task-level bootstrap. Tasks are drawn with replacement, and a task's repeats travel with it, so repeats are never counted as new tasks. The default is the expanded percentile interval (Hesterberg, arXiv:1411.5279, §5.3), which corrects the plain percentile interval's under-coverage with few tasks. At least 2,000 resamples. The seed and the number of resamples are written into the output.

For each candidate against the baseline:

- **Paired test**: on the tasks both sides ran, take each task's difference in pass rate (candidate − baseline). The p-value is a two-sided sign-flip permutation test on those differences, with |sum| as the statistic.
  - With one attempt per task every difference is −1, 0 or +1, and the test is exactly the exact McNemar test (`method: "mcnemar"`), the same p-value as SciPy's `binomtest(wins, wins + losses, 0.5)`.
  - With repeats (`method: "permutation"`), a task that moves from 0/4 to 4/4 weighs more than one that moves from 2/4 to 3/4. Engine 1.0.0 used a sign test here, which threw that size away. In a simulation (22 tasks, 8 samples, +25% relative gain) the permutation test found the gain 64.5% of the time against 54.0% for the sign test (`simulation.test.ts`).
  - The distribution is exact, built by dynamic programming over partial sums. Only when there are more than 2^20 distinct partial sums (continuous scores on many tasks) does it fall back to 20,000 seeded Monte Carlo flips with the +1 correction.
  - `candidateBetter` and `baselineBetter` still count tasks, and `moreNeeded` is still the sign-test heuristic.
- **Multiplicity**: with more than one comparison, p-values are Holm-adjusted across them. `significant` is decided on `pAdjusted`. By default the comparisons are each candidate against the baseline, so a conclusion can change with the choice of baseline. With `pairs: "all"` (`--all-pairs`), every pair of harnesses is compared once and Holm covers all of them; in each comparison `baseline` is the harness listed first.
- **More disagreements needed**: how many more disagreeing tasks, split the same way, before the unadjusted p clears alpha. A heuristic, not a power calculation.
- **Difference** and **relative gain** in mean pass rate, each with a paired task-level bootstrap interval (both sides resample the same tasks).
- **Bar** (optional): cleared only when the lower bound of the relative-gain interval is at least `minRelativeGain` and, unless turned off, mean tokens per attempt are not higher than the baseline's. An interval that spans zero can never clear a positive bar.

Tasks missing on one side are left out of that comparison and listed in `unmatchedTasks`. They are never scored as 0.

The verdict covers the tasks in the input only. It says nothing about tasks that were not run.

## CLI

```bash
node --experimental-strip-types src/cli/verdict.ts examples/verdict-input.json
node --experimental-strip-types src/cli/verdict.ts examples/sample-runs.json --format markdown
cat results.json | node --experimental-strip-types src/cli/verdict.ts - --min-relative-gain 0.10
```

The input file is either a verdict input (below) or a full `harnessbench-runs` v1 file, which is graded exactly as the app grades it. Grading a runs file needs `npm ci` first (it uses zod). A verdict input needs nothing beyond Node.

| Option | Meaning |
| --- | --- |
| `--baseline <id>` | Harness to compare against. Default: the first harness. |
| `--seed <n>` | Bootstrap seed, 0 to 4294967295. Default 20261205. |
| `--resamples <n>` | Bootstrap resamples, at least 2000. Default 2000. |
| `--alpha <x>` | Significance level, above 0 and below 1. Default 0.05. |
| `--level <x>` | Interval level. Default 0.95. |
| `--min-relative-gain <x>` | Add a bar: the relative-gain lower bound must be at least `x` (0.10 is +10%). Must be above -1. |
| `--allow-more-tokens` | With a bar, do not require tokens to be not higher. |
| `--format json\|markdown` | Output format. Default json. |
| `--all-pairs` | Compare every pair of harnesses, Holm-adjusted across all pairs. |
| `--fail-on-regression` | Exit 1 when a candidate is significantly worse than the baseline (adjusted p). With `--all-pairs`, only pairs with the baseline count. |

Exit codes: `0` verdict written, `1` regression with `--fail-on-regression`, `2` bad arguments or input (message on stderr).

### Calling it from Python

```python
import json, subprocess

def harnessbench_verdict(results, checkout, **options):
    payload = {"kind": "harnessbench-verdict-input", "version": 1, "results": results, **options}
    out = subprocess.run(
        ["node", "--experimental-strip-types", "--no-warnings", f"{checkout}/src/cli/verdict.ts", "-"],
        input=json.dumps(payload), capture_output=True, text=True, check=True,
    )
    return json.loads(out.stdout)
```

## Input: `harnessbench-verdict-input` v1

```json
{
  "kind": "harnessbench-verdict-input",
  "version": 1,
  "baseline": "base",
  "seed": 7,
  "resamples": 2000,
  "bar": { "minRelativeGain": 0.10, "tokensNotHigher": true },
  "results": [
    { "task": "fix-off-by-one", "harness": "base", "passed": false, "tokens": 1800 },
    { "task": "fix-off-by-one", "harness": "adapter", "passed": true, "tokens": 1600 }
  ]
}
```

| Field | Required | Meaning |
| --- | --- | --- |
| `results[]` | yes | One entry per attempt: `task` (string), `harness` (string), `passed` (boolean). Optional `tokens` and `costUsd` (numbers). |
| `baseline` | no | Harness id to compare against. Default: first in `harnesses`, or first seen in `results`. |
| `pairs` | no | `"baseline"` (default) or `"all"`: every pair of harnesses, Holm across all pairs. |
| `harnesses` | no | Display order. Every harness in `results` must be listed. |
| `alpha` | no | Above 0 and below 1, default 0.05. |
| `level` | no | Interval level, default 0.95. |
| `resamples` | no | At least 2000, default 2000. |
| `seed` | no | Unsigned 32-bit integer, default 20261205. |
| `method` | no | `"expanded-percentile"` (default) or `"percentile"`. |
| `bar` | no | `minRelativeGain` (number above -1) and `tokensNotHigher` (boolean, default true). Mean tokens count only when every attempt reports tokens. |

See `examples/verdict-input.json` for a complete file.

## Output: `harnessbench-verdict` v1

```text
{
  kind: "harnessbench-verdict", version: 1, engine: "1.1.0",
  alpha, level, resamples, seed, intervalMethod, baseline,
  harnesses: [{ harness, tasks, attempts, successes, passRate, interval, meanTokens, meanCostUsd }],
  comparisons: [{
    baseline, candidate, tasks, candidateBetter, baselineBetter, same,
    method: "mcnemar" | "permutation", p, pAdjusted, significant, leader: "baseline" | "candidate" | null,
    moreNeeded, difference, relativeGain,
    tokens: { baseline, candidate, higher } | null,
    bar: { minRelativeGain, tokensNotHigher, cleared, reason } | null
  }],
  multiplicity: { method: "holm" | "none", comparisons, pairs: "baseline" | "all" },
  unmatchedTasks: [{ harness, missing: [task ids] }],
  notes: [strings]
}
```

Every `interval`, `difference` and `relativeGain` has `{ estimate, low, high, level, method, resamples, seed, tasks }`. `meanTokens` and `meanCostUsd` are null unless every attempt reported them. `relativeGain` is null when the baseline passed nothing. When some resample's baseline passed nothing, `relativeGain.high` is unbounded: `Infinity` in TypeScript, `null` in JSON.

## TypeScript API (`src/lib/verdict/index.ts`)

| Export | Signature | Notes |
| --- | --- | --- |
| `verdict` | `(input: VerdictInput) => Verdict` | The whole verdict. Throws on malformed input. |
| `signTestP` | `(wins, losses) => number` | Two-sided exact sign test. |
| `signFlipPermutationP` | `(differences, { next? }) => { p, method, nonZero }` | Two-sided sign-flip permutation test on paired differences. |
| `mcnemarExactP` | `(onlyCandidatePassed, onlyBaselinePassed) => number` | Same test, 2×2 naming. |
| `holm` | `(pValues: number[]) => number[]` | Holm step-down adjusted p-values, input order. |
| `moreDisagreementsNeeded` | `(wins, losses, alpha?, cap?) => number \| null` | Heuristic. |
| `minimumDisagreements` | `(alpha?) => number` | 6 at alpha 0.05. |
| `taskBootstrap` | `(rates: number[], options?) => Interval \| null` | One rate per task. |
| `pairedTaskBootstrap` | `(pairs: {baseline, candidate}[], options?) => PairedInterval \| null` | Difference and relative gain. |
| `passAtK` | `(n, c, k) => number` | Unbiased pass@k, 1 − C(n−c, k)/C(n, k). |
| `meanPassAtK` | `(tasks: {n, c}[], k) => number \| null` | Mean over tasks with at least k samples. |
| `createRng` | `(seed) => Rng` | xoshiro128** with a splitmix32-style seeder. |
| `wilson` | `(successes, n, z?) => {low, high}` | Still exported and tested. The engine does not use it: every interval it reports is a task-level bootstrap, with or without repeats. |

Bootstrap options: `{ resamples?: number (≥ 2000), seed?: number, level?: number, method?: "expanded-percentile" | "percentile" }`.

`ENGINE_VERSION` changes when any output number can change for the same input and seed.

## How it is tested

`npm test` runs all of these. Nothing needs the network.

| Check | Where | Result at the time of writing |
| --- | --- | --- |
| Sign test against SciPy `binomtest`, 25 (wins, losses) cases, tolerance 1e-9 | `golden.test.ts`, `golden/scipy-binomtest.json` | all pass |
| Normal CDF, normal quantile and Student t quantile against SciPy | `golden.test.ts`, `golden/scipy-distributions.json` | all pass |
| pass@k against exact rational arithmetic, 10 cases, 1e-12 | `golden.test.ts`, `golden/pass-at-k.json` | all pass |
| Task bootstrap with repeats, 6 cases, against an independent Python copy of the generator and rule, 1e-9 | `golden.test.ts`, `golden/bootstrap-reference.json` | all pass |
| Same 6 cases against SciPy's own `scipy.stats.bootstrap` (percentile, 100,000 resamples), within one lattice step | same | all pass |
| Coverage, 10 tasks × 5 repeats, task pass probability 0.1, 0.5 or 0.9, 2,000 datasets | `simulation.test.ts` | expanded percentile 97.0%, plain percentile 93.2%, pooled Wilson 74.1%. The test requires ≥ 93%. |
| No effect, 22 tasks × 4 samples, pass probability 0.05, 0.5 or 0.95, 2,000 datasets | `simulation.test.ts` | bar (relative-gain lower bound ≥ 10%) cleared 0.25%; the old point-estimate rule 18.8%; sign test rejects 2.05%; permutation test rejects 2.30%. The test requires ≤ 5% for the bar and both tests. |
| Three candidates, no effect, 60 tasks, 4,000 datasets | `simulation.test.ts` | any false "holds": unadjusted 8.5%, Holm 2.3%. The test requires ≤ 5% with Holm. |

The simulations are seeded and single-threaded, so they print the same numbers on every run. The golden fixtures are regenerated with `python3 scripts/golden/make_golden.py` (needs SciPy and NumPy), which records the library versions it used.

## Planning: power

`npm run power -- --tasks 22,163 --samples 8 --gain 0.10 --bar 0.10 --format markdown` simulates suites with a true relative gain and runs each one through `verdict()`, so the numbers reflect the real decision rule. Each task's baseline pass probability is uniform on `--base-rate` (default 0.2 to 0.8), and the candidate's is that times 1 + gain. It reports how often the paired test is significant, how often the bar clears, and how often the call goes the wrong way.

A bar set at the gain you expect clears rarely, at any suite size: the interval's lower bound sits below the true value most of the time. With a true +10% gain, 8 samples and the +10% bar, 300 suites per row gave:

| Tasks | Significant | Clears the bar |
| --- | --- | --- |
| 22 | 15.0% | 3.3% |
| 163 | 76.7% | 2.7% |

With a true +25% gain, the bar cleared 30.7% of the time at 22 tasks and 97.0% at 163.
