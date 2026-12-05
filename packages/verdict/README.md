# harnessbench-verdict

Did your agent change actually help? `harnessbench-verdict` takes per-attempt pass/fail results for two or more configurations run on the same tasks and says whether the difference could be chance.

- **Paired test.** Exact McNemar with one attempt per task; a sign-flip permutation test on per-task differences with repeats. Repeats are never counted as new tasks.
- **Task-level bootstrap intervals** for each pass rate, the difference, and the relative gain. Seeded, so the same input gives the same output.
- **Holm adjustment** when more than one candidate is compared with the baseline.
- **An optional bar**: "the relative-gain lower bound is at least +10%, and tokens did not go up".
- **Unbiased pass@k**, and a **power simulator** for planning how many tasks you need.

Zero runtime dependencies. Node 22 or later (CI tests 22 and 24). ESM only.

## Command line

```bash
npx harnessbench-verdict results.json --format markdown
cat results.json | npx harnessbench-verdict - --min-relative-gain 0.10 --fail-on-regression
```

| Option | Meaning |
| --- | --- |
| `--baseline <id>` | Harness to compare against. Default: the first harness. |
| `--seed <n>` | Bootstrap seed, 0 to 4294967295. Default 20261205. |
| `--resamples <n>` | Bootstrap resamples, at least 2000. Default 2000. |
| `--alpha <x>` | Significance level. Default 0.05. |
| `--level <x>` | Interval level. Default 0.95. |
| `--min-relative-gain <x>` | Add a bar: the relative-gain lower bound must be at least `x` (0.10 is +10%). |
| `--allow-more-tokens` | With a bar, do not require tokens to be not higher. |
| `--format json\|markdown` | Output format. Default json. |
| `--fail-on-regression` | Exit 1 when a candidate is significantly worse than the baseline (adjusted p). |

Exit codes: `0` verdict written, `1` regression with `--fail-on-regression`, `2` bad arguments or input.

This package reads verdict inputs. Grading a full HarnessBench runs file needs a checkout of [harnessbench-app](https://github.com/rishabhshukla0912/harnessbench-app).

### Planning: how many tasks?

```bash
npx harnessbench-power --tasks 22,60,120 --samples 3 --gain 0.10 --format markdown
```

Simulates suites with a true relative gain and runs each through the same verdict, so the numbers reflect the real decision rule.

## Input

```json
{
  "kind": "harnessbench-verdict-input",
  "version": 1,
  "baseline": "base",
  "bar": { "minRelativeGain": 0.10, "tokensNotHigher": true },
  "results": [
    { "task": "fix-off-by-one", "harness": "base", "passed": false, "tokens": 1800 },
    { "task": "fix-off-by-one", "harness": "adapter", "passed": true, "tokens": 1600 }
  ]
}
```

One `results` entry per attempt: `task`, `harness`, `passed`, and optional `tokens` and `costUsd`. Optional top-level fields: `baseline`, `harnesses` (display order), `alpha`, `level`, `resamples`, `seed`, `method` (`"expanded-percentile"` or `"percentile"`), `bar`. Tasks missing on one side are left out of that comparison and listed in `unmatchedTasks`, never scored as 0.

## From TypeScript or JavaScript

```ts
import { verdict, passAtK } from "harnessbench-verdict";

const v = verdict({ kind: "harnessbench-verdict-input", version: 1, results });
for (const c of v.comparisons) {
  console.log(c.candidate, c.p, c.significant ? "holds" : "could be chance");
}
```

Also exported: `signTestP`, `signFlipPermutationP`, `mcnemarExactP`, `holm`, `taskBootstrap`, `pairedTaskBootstrap`, `passAtK`, `meanPassAtK`, `simulatePower`, `createRng`, `wilson`, and `ENGINE_VERSION`. Types ship with the package.

## From Python

```python
import json, subprocess

def harnessbench_verdict(results, **options):
    payload = {"kind": "harnessbench-verdict-input", "version": 1, "results": results, **options}
    out = subprocess.run(["npx", "--yes", "harnessbench-verdict", "-"],
                         input=json.dumps(payload), capture_output=True, text=True, check=True)
    return json.loads(out.stdout)
```

## Output and how it is checked

The output format, every field, and the checks behind the statistics (golden tests against SciPy, seeded coverage and false-positive simulations) are in [docs/verdict-engine.md](https://github.com/rishabhshukla0912/harnessbench-app/blob/main/docs/verdict-engine.md). `ENGINE_VERSION`, which is also the package version, changes whenever an output number can change for the same input and seed.

## License

Apache-2.0
