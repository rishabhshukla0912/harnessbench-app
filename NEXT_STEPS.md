# Next steps

## Where things stand

- **Import real runs.** A runs file holds tasks with their checks, harnesses with their configs, and one trace per attempt. The grader reads only what the file reports, and the diagnosis cites trace events (`src/lib/harness/ingest.ts`, `grader.ts`).
- **Say when a difference could be chance.** The verdict engine in `src/lib/verdict/` has the paired test (exact McNemar with one attempt per task, a sign-flip permutation test on per-task differences with repeats), a seeded task-level bootstrap interval, Holm adjustment for more than two harnesses, and how many more flipped tasks a result needs. `metrics.ts` calls it for `pairedComparison` and `baselineComparisons`, and `src/cli/verdict.ts` exposes it as a JSON CLI. Golden tests check it against SciPy, and seeded simulations check coverage and false-positive rates ([docs/verdict-engine.md](docs/verdict-engine.md)). `stats.test.ts` pins the seeded coding study at p = 0.25 and the sample runs file at p = 0.50.

## Open

1. **Make runs files easy to produce.** Done: the Inspect AI log importer (`src/cli/import-inspect.ts`, also in the app for `.json` logs) and the JSON Schema (`schema/runs.schema.json`). Also done: `npm run record` (keel's CLI, ported) records OpenAI-compatible endpoints on scripted tool tasks, and `src/lib/recorder/recorder.ts` records agents with their own tool loop (one file with no imports, to copy). Open: publish the recorder to npm if copying it gets in the way.
2. **More importers.** Done: CauseKeel, Langfuse and OpenTelemetry (OTLP/JSON) trace importers (`npm run import:traces`, `src/cli/import-traces.ts` and `src/lib/harness/trace-importers/`), added in [#15](https://github.com/rishabhshukla0912/harnessbench-app/pull/15). Auto-instrumentation for frameworks such as LangGraph waits until someone uses the plain recorder on a real agent.
3. **Policy in the runs format.** Add a way to report a policy violation, such as an `error` event with `errorKind: "policy"` or a run-level field. Then the policy row can come back for imported runs.
4. **One diagnosis code path.** The simulator still diagnoses from `reason` tags it plants itself. Have the engine emit `ok` and `errorKind` like a real trace does, and run the same `diagnoseTrace` rules on both.
5. **Paired tests on cost and latency.** Today they are shown, not tested.
6. **Storage.** Imported runs live in browser storage, about 2.5 MB per file. Add server-side storage only after real users need to share results.
7. **Publish the verdict engine.** `npm run build:verdict` builds `packages/verdict`, and CI installs the packed tarball into a fresh project and checks it (`npm run check:verdict-pack`). The package has its own README, CHANGELOG and `packages/verdict/RELEASING.md`. 1.1.0 is on npm as `harnessbench-verdict`. Open: point harnesskit at it instead of its vendored copy.
