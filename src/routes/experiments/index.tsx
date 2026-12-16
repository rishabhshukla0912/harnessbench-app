import { useRef, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { AppShell } from "@/components/shell";
import { Button, PageHeader, Panel, Pill } from "@/components/bits";
import { INJECTION_META } from "@/lib/harness/catalog";
import { suiteById, versionNames } from "@/lib/harness/data";
import { downloadFile, workspaceBundle } from "@/lib/harness/export";
import { SAMPLE_RUNS } from "@/lib/harness/sample-runs";
import { importInspectLogs, isInspectLog } from "@/lib/harness/inspect-import";
import { formatWhen, harnessName, pct, spreadText, summarize } from "@/lib/harness/metrics";
import { useBench } from "@/lib/harness/store";

export const Route = createFileRoute("/experiments/")({
  component: ExperimentsPage,
});

function ExperimentsPage() {
  const experiments = useBench((state) => state.experiments);
  const configs = useBench((state) => state.configs);
  const customTasks = useBench((state) => state.customTasks);
  const names = versionNames(configs, experiments);

  return (
    <AppShell>
      <PageHeader
        kicker="Experiments"
        title="Controlled comparisons"
        lede="An experiment is the same tasks, the same grader, and at least two harness versions. Repeat it when you need a range, then keep the record."
        action={
          <Link
            to="/experiments/new"
            search={{ suite: "suite_coding", versions: "" }}
            className="inline-flex h-11 items-center rounded-md bg-brass px-4 text-sm font-medium text-brass-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brass/60"
          >
            New experiment
          </Link>
        }
      />
      <WorkspaceTools />
      {experiments.length === 0 ? (
        <Panel className="mt-6 text-center">
          <p className="text-sm font-medium">No experiments yet</p>
          <p className="mt-1 text-sm text-muted">
            Create one or import a runs file to see a paired comparison.
          </p>
        </Panel>
      ) : (
        <ul className="mt-6 flex flex-col gap-3">
          {experiments.map((experiment) => {
            const suite = suiteById(experiment.suiteId, customTasks);
            const imported = experiment.source === "imported";
            const columns = experiment.runs.length
              ? experiment.versionIds.map((id) => summarize(experiment.runs, id, harnessName(experiment, names, id)))
              : [];
            return (
              <li key={experiment.id}>
                <Link
                  to="/experiments/$experimentId"
                  params={{ experimentId: experiment.id }}
                  className="block rounded-lg bg-surface p-4 shadow-ring transition-colors hover:bg-raised md:p-5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brass/60"
                >
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="text-lg font-semibold">{experiment.name}</span>
                    <Pill tone={experiment.status === "complete" ? "pass" : "brass"}>{experiment.status}</Pill>
                    {imported ? <Pill tone="brass">Imported runs</Pill> : <Pill tone="fail">Simulated</Pill>}
                    {experiment.injection !== "none" ? (
                      <Pill tone="fail">{INJECTION_META[experiment.injection].label}</Pill>
                    ) : null}
                    {(experiment.repeats ?? 1) > 1 ? <Pill>{experiment.repeats} repeats</Pill> : null}
                  </span>
                  <span className="mt-2 block text-sm text-muted">
                    {imported
                      ? `${experiment.tasks?.length ?? 0} tasks · ${formatWhen(experiment.createdAt)}`
                      : `${suite?.name ?? experiment.suiteId} · seed ${experiment.seed} · ${formatWhen(experiment.createdAt)}`}
                  </span>
                  {experiment.note ? <span className="mt-2 block text-sm">{experiment.note}</span> : null}
                  {columns.length > 0 ? (
                    <span className="mt-4 grid gap-2 sm:grid-cols-2">
                      {columns.map((column) => (
                        <span key={column.versionId} className="rounded-md bg-bg px-3 py-2">
                          <span className="block text-sm">{column.name}</span>
                          <span className="mt-1 block font-mono text-sm tabular-nums">
                            {pct(column.successRate)} · {column.successes}/{column.attempts}
                            {spreadText(column.successLow, column.successHigh)
                              ? ` · ${spreadText(column.successLow, column.successHigh)}`
                              : ""}
                          </span>
                        </span>
                      ))}
                    </span>
                  ) : (
                    <Panel className="mt-3">
                      <span className="text-sm text-muted">Workers are still on this comparison.</span>
                    </Panel>
                  )}
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </AppShell>
  );
}

function WorkspaceTools() {
  const configs = useBench((state) => state.configs);
  const customTasks = useBench((state) => state.customTasks);
  const experiments = useBench((state) => state.experiments);
  const labRuns = useBench((state) => state.labRuns);
  const importBundle = useBench((state) => state.importBundle);
  const fileRef = useRef<HTMLInputElement>(null);
  const [notice, setNotice] = useState<string | null>(null);

  return (
    <div className="mt-4">
      <div className="flex flex-wrap gap-2">
        <Button
          variant="quiet"
          type="button"
          onClick={() => {
            const body = JSON.stringify(workspaceBundle({ configs, customTasks, experiments, labRuns }), null, 2);
            downloadFile("harnessbench-workspace.json", "application/json", body);
          }}
        >
          Export workspace
        </Button>
        <Button variant="quiet" type="button" onClick={() => fileRef.current?.click()}>
          Import JSON
        </Button>
        <Button
          variant="quiet"
          type="button"
          onClick={() => downloadFile("harnessbench-sample-runs.json", "application/json", JSON.stringify(SAMPLE_RUNS, null, 2))}
        >
          Download sample runs
        </Button>
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json,.eval"
          multiple
          className="hidden"
          onChange={(event) => {
            const files = [...(event.target.files ?? [])];
            event.target.value = "";
            if (!files.length) return;
            if (files.some((file) => file.name.endsWith(".eval"))) {
              setNotice(
                "The browser reads Inspect logs as .json. Convert .eval logs first (inspect log convert --to json), or use the import-inspect command.",
              );
              return;
            }
            void Promise.all(files.map((file) => file.text())).then((texts) => {
              let parsed: unknown[];
              try {
                parsed = texts.map((text) => JSON.parse(text));
              } catch {
                setNotice("That file is not JSON.");
                return;
              }
              if (parsed.some(isInspectLog)) {
                if (!parsed.every(isInspectLog)) {
                  setNotice("Import Inspect logs on their own, one log per harness.");
                  return;
                }
                const result = importInspectLogs(parsed);
                if ("error" in result) {
                  setNotice(result.error);
                  return;
                }
                const message = importBundle(result.runs);
                setNotice(result.dropped.length ? `${message} ${result.dropped.join(" ")}` : message);
                return;
              }
              if (parsed.length > 1) {
                setNotice("Choose one file, or two or more Inspect logs.");
                return;
              }
              setNotice(importBundle(parsed[0]));
            });
          }}
        />
      </div>
      <p className="mt-3 text-sm text-muted">
        Import takes a workspace export, a runs file recorded from your own agent (tasks with their checks, harnesses
        with their configs, and one trace per attempt; the sample shows the format), or two or more Inspect AI logs in
        .json form, one per harness. The file is read in this browser and stored here only. Nothing is uploaded.
      </p>
      {notice ? <p className="mt-2 text-sm" role="status">{notice}</p> : null}
    </div>
  );
}
