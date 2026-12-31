# HarnessBench

**Did your agent harness change actually help?**

**Try it:** [harnessbench-app-demo.vercel.app](https://harnessbench-app-demo.vercel.app). It opens on a sample import; your own runs stay in your browser.

You changed a retry policy, added a tool, or swapped the context strategy, then reran your eval: 5/10 became 8/10. HarnessBench tells you whether that is a real improvement or noise, what changed between the two configs, and why the worse side failed on each task that flipped, citing the trace event behind each cause.

![Overview: two harnesses, the tasks that differ, and the paired test](docs/overview.png)

It is a small web app that runs in your browser. The app never calls a model. You record runs from your own agent (or with the `record` command below), export them as one JSON file, and import that file. Nothing is uploaded anywhere, and the page makes no third-party requests: the fonts ship with the app.

## What you get

- **A paired significance test.** Both harnesses ran the same tasks, so only the tasks that flip carry evidence. HarnessBench counts them, runs an exact test, and says *could be chance* until the result holds. It also says how many more flipped tasks, split the same way, it would take.
- **What changed.** Each harness config is hashed and diffed, so the verdict reads like `loop.retries 0 → 2, tools +run_tests`.
- **Failure causes that cite the trace.** A cause is named only when a trace event supports it: a tool that errored and never recovered, a run that hit its step limit, or an agent that declared success after a red test run. Otherwise it says **insufficient evidence**.
- **A grader that reads outcomes, not claims, as reported by your recorder.** Checks read the outcome fields your recorder wrote after the attempt (for example hidden test results), not what the agent said it did. HarnessBench cannot verify that your recorder read those values from the environment. That part is up to the recorder.

![Experiment page: verdict, what changed, metrics, and the task matrix](docs/experiment.png)

## Quick start

Requires Node 22.12 or later.

```bash
git clone https://github.com/rishabhshukla0912/harnessbench-app.git harnessbench
cd harnessbench
npm install
npm run dev        # http://localhost:3000
```

The app opens on a sample import: two coding harnesses, four tasks, 1/4 vs 3/4. Two tasks flip, both one way, p = 0.50, so the verdict is *could be chance*. To try your own data, click **Import your runs** and load a runs file (format below).

## Deploy your own

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Frishabhshukla0912%2Fharnessbench-app)

There is no backend, database or API key to set up: runs live in each visitor's browser. `npm run build` picks a deploy preset from the environment, so Vercel and Netlify need no configuration, and anywhere else `node .output/server/index.mjs` serves it (set `PORT` to change the port).

Every response carries security headers, set in `vite.config.ts`: a content security policy that only allows the site's own origin, plus `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy` and HSTS. If you add a third-party script, font or analytics, add its origin to the policy there.

## Is the difference real?

Every experiment runs the same tasks on each harness, so the comparison is paired. Tasks that pass on both or fail on both say nothing about which harness is better.

- **One attempt per task:** exact McNemar test, a two-sided binomial test on the tasks that flip.
- **Repeats:** each task's pass rate per harness, then a sign-flip permutation test on the per-task differences (with one attempt per task this is exactly the McNemar test). Repeats are never pooled as if they were new tasks.
- **More than two harnesses:** each one is compared with the first, the baseline, and the p-values are Holm-adjusted so one lucky comparison does not read as a win. A result can depend on which harness is the baseline: `verdict --all-pairs` compares every pair and adjusts across all of them. The command-line output names harnesses by the names in your runs file.

The verdict covers the tasks in your file. It says nothing about tasks you did not run.

Task success also carries a 95% task-level bootstrap interval: tasks are resampled with their repeats, so repeats never shrink the interval as if they were new tasks. The seed and the number of resamples are recorded in the export. Even when every flipped task favors one harness, p stays above 0.05 until there are at least **6** of them. That is why small evals usually read *could be chance*, and that is the point.

### Adapter metrics

For imported runs, an optional **Adapter metrics** panel on the experiment page (and the JSON export) adds five descriptive numbers per harness, ported from keel:

- **pass@1 and pass@k:** the unbiased estimator 1 − C(n−c, k)/C(n, k) per task, averaged over tasks. pass@k needs at least 2 attempts per task.
- **Recovery rate:** of the runs that saw a tool error, the share that later had a successful tool event and passed.
- **Tool-call accuracy:** the share of tool calls not marked `unknown_tool` or `invalid_args`.
- **Efficiency:** passing runs per 1,000 tokens. It needs `tokens` on every run. If any run leaves it out, the panel says so instead of showing an inflated number.
- **Hallucination rate:** the share of runs that called a tool the harness does not register (`errorKind: "unknown_tool"`) or that the file marks `outcome.hallucinated: true`. Your grader decides `hallucinated`, for example an answer with a number, price, or document fact the tools never returned. When no run reports it, only unknown-tool calls count, so the rate is a lower bound, and the panel shows how many runs were judged.

They are not tested for significance. keel's live-endpoint proxy was not ported: the web app still never calls a model. keel's command-line runner was, as `npm run record` below.

## Import real runs

Record attempts from your own agent loop and write them to one JSON file. On the Experiments page, **Import JSON** loads it and **Download sample runs** gives a complete example.

```json
{
  "kind": "harnessbench-runs",
  "version": 1,
  "name": "Retry on 5xx vs no retry",
  "tasks": [
    { "id": "refund-window", "name": "Answer the refund-window question",
      "checks": [{ "type": "tool_called", "tool": "search" }, { "type": "answer_includes", "text": "30 days" }] }
  ],
  "harnesses": [
    { "id": "v1", "name": "No retry", "config": { "retries": 0 } },
    { "id": "v2", "name": "Retry on 5xx", "config": { "retries": 2 } }
  ],
  "runs": [
    { "task": "refund-window", "harness": "v1", "costUsd": 0.012, "tokens": 4100,
      "events": [
        { "id": "c1", "type": "tool_call", "t": 300, "tool": "search", "args": { "q": "refund policy" } },
        { "parent": "c1", "type": "tool_result", "t": 900, "ok": false, "errorKind": "unavailable", "error": "503" },
        { "type": "claim", "t": 1200 }
      ],
      "outcome": { "answer": "I could not find the policy." } }
  ]
}
```

That fragment shows the shape. A real file needs a run for every task on every harness.

**Tasks** carry their own checks: `tool_called`, `answer_includes`, `tests_passed`, `patch_applied`, `command_finished`, `evidence_cited`, `fact_held`, and `score_passed` (an external scorer's verdict, reported in `outcome.scores`).

**Harnesses** carry whatever config your agent uses, as any JSON. It is hashed and diffed against the baseline.

**Runs** need `task`, `harness`, and `events`. Optional: `trial` (otherwise runs number in file order), `costUsd`, `tokens`, and `durationMs` (defaults to the last event's `t`). Leave out what your recorder does not know: a harness with any run missing `costUsd` shows cost as *not reported* rather than $0, and so does latency when a run has no `durationMs` and some event has no `t`.

A file holds up to 10,000 tasks, 200,000 runs and 10,000 events per run. The web app's import also needs it under 2.5 MB after import; the command-line tools do not.

**Events** use the types `model_call`, `tool_call`, `tool_result`, `verification`, `retry`, `claim`, `state`, `error`, `run_start`, and `run_end`, with these fields:

| Field | Meaning |
| --- | --- |
| `t` | Milliseconds since the attempt started. Optional: without it, events keep file order. |
| `id`, `parent` | Optional. A result with a `parent` inherits that call's `tool`. |
| `ok` | `true` or `false` on a call or result. |
| `errorKind` | `timeout`, `unavailable`, `unknown_tool`, `invalid_args`, `invalid_result`, `budget`, or `step_limit`. |
| `passed` | On `verification` events, for tests the agent ran itself. |
| `data` | Extra values to show in the trace. |

**Outcome** is what your environment observed after the attempt: `answer`, `testsPassed` (hidden tests), `patchApplied`, `commandFinished`, `citations`, `factHeld`, `scores`, and `hallucinated` (your grader's call that the answer states facts the tools did not return; read only by the hallucination rate, not by checks).

### How grading and diagnosis work

- A tool counts as called only when a call or result for it says `ok: true`.
- A check whose outcome the file does not report fails as *not reported*. Nothing is assumed, and no cause is invented for it.
- The diagnosis tries rules in order, and each rule cites the events it matched:
  1. A budget or step-limit stop. It has its own category, *Step or budget limit*, and does not count as a loop.
  2. A cause tied to the failed check: an unknown tool, a failure that never recovered, a missing call, finishing after red tests, finishing with no test run, or green agent tests with red hidden tests.
  3. Three identical calls.
  4. Any error that never recovered.
- When no rule matches, the diagnosis says the evidence is not enough.
- The importer rejects a file unless every task has the same number of runs on every harness. Otherwise the columns would not be comparable.

### From your own agent loop (recorder)

[`src/lib/recorder/recorder.ts`](src/lib/recorder/recorder.ts) writes the runs file for you. It has no imports, so copy it into your project. Wrap each attempt in `recorder.run` and each tool call in `run.tool`:

```ts
const recorder = createRecorder({ name, tasks, harnesses }); // as in the file format above

await recorder.run({
  task: "refund-window",
  harness: "v2",
  agent: async (run) => {
    run.modelCall({ promptTokens: 200, completionTokens: 20, costUsd: 0.001 });
    const page = await run.tool("search", { q: "refund policy" }, () => search("refund policy"));
    run.claim();
    return answerFrom(page);
  },
  grade: async ({ result }) => ({ answer: result, testsPassed: await runHiddenTests() }),
});

writeFileSync("runs.json", JSON.stringify(recorder.runsFile()));
```

- `run.tool` returns what the tool returns and rethrows what it throws, so your retry logic does not change. For tools that return errors, pass a fourth argument that reads the failure from the result. `run.toolCall(name, args)` does the same in two steps, with `.ok()` and `.fail(error, kind)`.
- `grade` reads the environment after the agent stops, also when it threw, and its time is not counted. Without it, a string the agent returns becomes the answer. If `grade` throws, the attempt is not kept.
- An error gets an `errorKind` from its own `errorKind`, name, code or HTTP status, never from its message. Throw `ToolError(message, kind)` to set it. Use `run.error("Stopped after 20 turns", "step_limit")` for limits.
- Call `run.claim()` when the agent says it is done and `run.verification(passed)` when it runs tests. The diagnosis needs both to say that it finished after red tests.
- If any model call leaves out tokens or cost, that total reads as *not reported* for the run.
- Tool arguments and error messages are written to the file. Tool results are not. Pass arguments without secrets.
- To record the baseline and the candidate from different branches, save each with `runsFile({ partial: true })` and join them with `mergeRunsFiles([baseline, candidate])`.

`npm run example:recorder -- runs.json` runs [a small offline example](examples/record-own-agent.ts).

### From a model endpoint (`record`)

To compare two models or adapters on tool-calling tasks without writing a recorder, describe the tasks and one OpenAI-compatible endpoint per harness in a spec file, and let `record` run them:

```bash
npm run record -- examples/record-spec.json --trials 3 --out runs.json
node --experimental-strip-types src/cli/verdict.ts runs.json --format markdown
```

- Any `/chat/completions` server works, including local ones (Ollama, vLLM, llama.cpp, LM Studio). It runs on your machine. The web app has no endpoint proxy.
- Each task has a `prompt`, the text the final answer must contain (`expect`), and scripted `tools`: each returns the `result` you give it, so a run measures the model, not a live service. `failFirst` makes a tool's first call in each run fail, so recovery can be measured. A call to an unlisted tool is recorded as `unknown_tool`, and missing arguments as `invalid_args`.
- A task passes when every required tool was called successfully and the answer contains `expect`. On a `grounding` task, a failed run is marked `outcome.hallucinated` (keel's rule).
- Keys come from each harness's `apiKeyEnv`, else `HARNESSBENCH_API_KEY`, else `OPENAI_API_KEY`, and are never written to the file. `OPENAI_API_KEY` is only sent to `https://api.openai.com`; for any other server, name its variable in `apiKeyEnv`. A key is never sent over plain `http` except to localhost: `record` stops with an error instead. The harness config in the file records the endpoint's origin, model, temperature, round limit and system prompt.
- An endpoint error or a run that never answers is recorded as an `unavailable` or `step_limit` error and fails, so every task keeps the same number of runs. When any run never got an answer from its endpoint, `record` still writes the file but prints a warning per harness and exits with code 1, and the report diagnoses those runs as an environment failure rather than a missing tool call.
- keel task files work too: `title` for `name`, and a single `tool` for `tools`.

This is keel's `run` command, ported. Its ten built-in tasks are not: three of them are in `examples/record-spec.json`.

### From Inspect AI logs

If you run evals with [Inspect AI](https://inspect.aisi.org.uk/), give one log per harness. The first is the baseline:

```bash
npm run import:inspect -- base.eval candidate.eval --harness-name "no retry" --harness-name "retry on 5xx" --out runs.json
```

Each sample epoch becomes one run. A run passes when the scorer you name (`--scorer`, default the first) gives `C`, `true`, or a number at or above `--pass-threshold` (default 1), the same rule as Inspect's `accuracy`. Tool events become `tool_call` and `tool_result` events, with Inspect's error types mapped to error kinds. Sample limits become `step_limit`, `budget` or `timeout` errors, so the diagnosis can cite them. Tasks missing from a log are left out, and uneven epoch counts are cut to the smallest; the command prints a note for each.

It reads `.json` and `.eval` logs (`.eval` needs Node 22.15 or later, for zstd). The app's **Import JSON** also takes two or more Inspect logs in `.json` form (`inspect log convert --to json`). `examples/inspect/` holds two real logs made with Inspect's mock model.

### From CauseKeel, Langfuse, and OpenTelemetry traces

Convert production or staging traces from CauseKeel v1 (`docs/trace-schema.v1.json`), Langfuse JSON exports, or OpenTelemetry OTLP/JSON span exports into a validated `harnessbench-runs` v1 file:

```bash
# Paired CauseKeel baseline and candidate exports
npm run import:traces -- --format causekeel \
  --baseline examples/traces/causekeel-baseline.json \
  --candidate examples/traces/causekeel-candidate.json \
  --out runs.json

# Combined Langfuse or OpenTelemetry OTLP/JSON export (auto-detected)
npm run import:traces -- examples/traces/langfuse-export.json --out langfuse-runs.json
npm run import:traces -- examples/traces/otel-export.json --out otel-runs.json
```

Each generated file is validated against `schema/runs.schema.json` and the importer cross-checks before writing. Programmatic helpers (`importTraces`, `importCauseKeelTraces`, `importLangfuseTraces`, `importOtelTraces`, single-arm importers, `buildRunsFile`, and `validateRunsFile`) are exported from `src/lib/harness/trace-importers/index.ts`.

### JSON Schema

[`schema/runs.schema.json`](schema/runs.schema.json) describes the runs file, for editors and for recorders written in other languages. It is generated from the importer's own schema (`npm run schema`), and a test fails if the two drift. It checks shape only: the importer also checks that ids resolve and that every task has the same number of runs on every harness.

## On the command line

The same verdict engine runs as a JSON-in, JSON-out command from a checkout. It reads a runs file (graded the same way the app grades it) or a plain list of pass/fail results, and prints a JSON or Markdown verdict.

```bash
npm ci
node --experimental-strip-types src/cli/verdict.ts examples/sample-runs.json --format markdown
```

For everything the experiment page shows, use `report`. It prints the app's Markdown export (verdict, metrics, task table) plus adapter metrics, what changed between the configs, and failure causes: each harness's causes with counts, and for every task that flips, the cause on the losing side and the trace events it cites.

```bash
npm run report -- runs.json                       # Markdown
npm run report -- runs.json --format json --out report.json
npm run report -- runs.json --baseline candidate --tasks all --flips 50
```

`--tasks` picks the task table rows: `flipped` (default, tasks where the harnesses differ), `all`, or `none`. `--flips` caps the flipped tasks listed per comparison (default 20). Like `verdict`, it reads runs files of any size.

[docs/verdict-engine.md](docs/verdict-engine.md) has the input and output formats, the options, the TypeScript API, and how the statistics are checked against SciPy and by simulation. `npm run build:verdict` builds the engine and this CLI as a zero-dependency package in `packages/verdict` (it reads verdict inputs only; grading a runs file needs a checkout), and `npm run check:verdict-pack` installs the packed tarball into a fresh project and runs it. The package is on npm as [`harnessbench-verdict`](https://www.npmjs.com/package/harnessbench-verdict): `npx harnessbench-verdict results.json --format markdown`. Releases follow [packages/verdict/RELEASING.md](packages/verdict/RELEASING.md).

### GitHub Action regression gate

Use the composite action at `action.yml` to run `harnessbench-verdict --fail-on-regression` in CI, write a Markdown summary to `$GITHUB_STEP_SUMMARY`, and expose `verdict`, `regression_detected`, and `exit_code` outputs:

```yaml
name: Eval Regression Gate
on: [pull_request]

jobs:
  verdict:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - id: gate
        uses: rishabhshukla0912/harnessbench-app@main
        with:
          runs-file: examples/sample-runs.json
          fail-on-regression: "true"
          alpha: "0.05"
          write-summary: "true"
      - run: echo "verdict=${{ steps.gate.outputs.verdict }} regression=${{ steps.gate.outputs.regression_detected }}"
```

## Simulated demos

So the pages have something to show before you import anything, HarnessBench includes a rule engine that writes traces from harness settings: tools, context strategy, retries, budgets, sandbox, and a small adapter program. Its results are labeled **Simulated** everywhere, with a banner on the experiment page. They show how the pages read. They are not measurements of any agent.

| Study | Harness | Task success | Paired test |
| --- | --- | --- | --- |
| Coding agents | Generation-only → Verify-and-repair | 50% → 80% | 3 tasks flip, all one way, p = 0.25. Could be chance. |
| General tool agents | Chat loop → Retrieval harness | 40% → 80% | 4 tasks flip, all one way, p = 0.13. Could be chance. |

The simulator also powers the **Harnesses**, **Suites**, and **Failure lab** pages: edit a config, save an immutable hashed version, run it against 20 built-in tasks, or inject a tool error, timeout, malformed payload, empty context, or red test.

## Pages

| Page | What it shows |
| --- | --- |
| Overview | The latest imported experiment: both pass rates, the tasks that differ, and the paired test. |
| Experiments | Every comparison, imported or simulated. Each one has the verdict, what changed, metrics, a task matrix, and the failure mix. |
| Run | One attempt: the trace, the grader's checks, and the events the diagnosis cited. |
| Harnesses, Suites, Failure lab | The simulator. |

**Export JSON** keeps runs and traces. **Export report** writes a Markdown summary with the paired test. Everything lives in browser storage until you export it. Importing an export checks it again rather than trusting it: simulated experiments are rerun by the simulator, and imported runs must match their tasks and harnesses and are passed or failed by their own checklist. Anything that does not check out is left out, and the import says how many.

## Limits

- Imported runs live in browser storage, about 2.5 MB per file. The command-line tools have no such limit: `verdict` graded a 45 MB file of 2,000 SWE-bench runs in under 2 seconds.
- The policy-violation row is hidden for imported runs, because the runs format cannot report violations yet.
- Paired tests cover pass/fail only. Cost and latency are shown, not tested.
- There is no shared server storage. That is deliberate until teams need to share results.

## Development

```bash
npm run dev         # dev server on :3000
npm test            # node --test, no extra runner
npm run typecheck
npm run lint
npm run build       # production build; `npm run preview` serves it
```

Built with TanStack Start, React 19, Tailwind CSS 4, zustand, zod, and Recharts. The build uses Nitro, which picks a deploy preset (Vercel, Netlify, Node) from the environment.

```
src/lib/harness/   the core: import, grader, diagnosis, stats, config diff, simulator
src/routes/        pages
src/components/    charts, trace view, harness form
```

The core in `src/lib/harness/` has no React dependency and is covered by the tests. Start there if you want to change how grading, diagnosis, or the paired test works. [NEXT_STEPS.md](NEXT_STEPS.md) lists what is planned.

Issues and pull requests are welcome.

## License

[Apache-2.0](LICENSE)
