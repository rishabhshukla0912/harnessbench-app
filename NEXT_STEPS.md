# Next steps

## Where things stand

- **Import real runs.** A runs file holds tasks with their checks, harnesses with their configs, and one trace per attempt. The grader reads only what the file reports, and the diagnosis cites trace events (`src/lib/harness/ingest.ts`, `grader.ts`).
- **Say when a difference could be chance.** `stats.ts` has the exact sign test (McNemar with one attempt per task), the Wilson interval, and how many more flipped tasks a result needs. `metrics.ts` has `pairedComparison` and `baselineComparisons`. The summary sentence, the experiment page, and both exports qualify every headline. `stats.test.ts` pins the seeded coding study at p = 0.25 and the sample runs file at p = 0.50.
- **Make runs files easy to produce.** This lives in the flipcount CLI: a zero-dependency Python recorder, a JSON Schema for the runs format, and an Inspect AI log importer.

## Open

1. **One copy of the core.** The import, grader, diagnosis, and stats code exists both here (`src/lib/harness/`) and in flipcount. Once flipcount is on npm, depend on it here instead.
2. **More importers.** Langfuse or OpenTelemetry traces next. Auto-instrumentation for frameworks such as LangGraph waits until someone uses the plain recorder on a real agent.
3. **Policy in the runs format.** Add a way to report a policy violation, such as an `error` event with `errorKind: "policy"` or a run-level field. Then the policy row can come back for imported runs.
4. **One diagnosis code path.** The simulator still diagnoses from `reason` tags it plants itself. Have the engine emit `ok` and `errorKind` like a real trace does, and run the same `diagnoseTrace` rules on both.
5. **Paired tests on cost and latency.** Today they are shown, not tested.
6. **Storage.** Imported runs live in browser storage, about 2.5 MB per file. Add server-side storage only after real users need to share results.
