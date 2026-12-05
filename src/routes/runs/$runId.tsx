import { useMemo, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { AppShell } from "@/components/shell";
import { PageHeader, Panel, Pill } from "@/components/bits";
import { TraceView } from "@/components/trace-view";
import { FAILURE_META, GRADER_VERSION, PROGRAM_LABEL } from "@/lib/harness/catalog";
import { taskById } from "@/lib/harness/data";
import { seconds, tokens, usd } from "@/lib/harness/metrics";
import { useBench } from "@/lib/harness/store";

export const Route = createFileRoute("/runs/$runId")({
  component: RunPage,
});

function RunPage() {
  const { runId } = Route.useParams();
  const experiments = useBench((state) => state.experiments);
  const labRuns = useBench((state) => state.labRuns);
  const customTasks = useBench((state) => state.customTasks);
  const [activeId, setActiveId] = useState<string | null>(null);

  const located = useMemo(() => {
    for (const experiment of experiments) {
      const run = experiment.runs.find((item) => item.id === runId);
      if (run) return { run, experiment, back: experiment.id, backLabel: experiment.name };
    }
    for (const lab of labRuns) {
      if (lab.run.id === runId) return { run: lab.run, experiment: null, back: null, backLabel: "Failure lab" };
    }
    return null;
  }, [experiments, labRuns, runId]);

  if (!located) {
    return (
      <AppShell>
        <PageHeader kicker="Run" title="That attempt is not stored" />
      </AppShell>
    );
  }

  const { run } = located;
  const imported = located.experiment?.source === "imported";
  const task = imported
    ? located.experiment?.tasks?.find((item) => item.id === run.taskId)
    : taskById(run.taskId, customTasks)?.task;
  const evidence = run.diagnosis?.evidenceIds ?? [];

  return (
    <AppShell>
      <PageHeader
        kicker={run.evaluation.passed ? "Passed" : "Failed"}
        title={task?.name ?? run.taskId}
        lede={imported ? `${run.configName} · ${run.versionHash}` : `${run.configName} · v${run.versionNumber} · ${run.versionHash}`}
      />
      <div className="mt-4 flex flex-wrap gap-2">
        <Pill tone={run.evaluation.passed ? "pass" : "fail"}>{run.evaluation.passed ? "Grader passed" : "Grader failed"}</Pill>
        {run.diagnosis ? <Pill tone="fail">{FAILURE_META[run.diagnosis.category].label}</Pill> : null}
        {run.recoveredFrom ? <Pill tone="brass">Recovered from {run.recoveredFrom.replaceAll("_", " ")}</Pill> : null}
        {(run.trial ?? 0) > 0 ? <Pill>Repeat {(run.trial ?? 0) + 1}</Pill> : null}
        {run.policyViolated ? <Pill tone="brass">Policy violation</Pill> : null}
        {imported ? (
          <Pill tone="brass">Imported run</Pill>
        ) : (
          <Pill>{PROGRAM_LABEL[run.specSnapshot?.runtime?.program ?? "general_loop"]}</Pill>
        )}
        {run.loop ? <Pill>Loop</Pill> : null}
      </div>
      <p className="mt-4 text-sm text-muted">
        {located.back ? (
          <Link to="/experiments/$experimentId" params={{ experimentId: located.back }} className="text-brass">
            {located.backLabel}
          </Link>
        ) : (
          <Link to="/lab" className="text-brass">
            {located.backLabel}
          </Link>
        )}
        {imported ? null : (
          <>
            <span> · </span>
            <Link to="/configs/$configId" params={{ configId: run.configId }} className="text-brass">
              Open harness
            </Link>
          </>
        )}
      </p>

      <div className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {[
          ["Latency", run.timed === false ? "not reported" : seconds(run.durationMs)],
          ["Cost", run.costReported === false ? "not reported" : usd(run.costUsd)],
          ["Tokens", run.tokens ? tokens(run.tokens) : "—"],
          ["Tool calls", String(run.toolCalls)],
        ].map(([label, value]) => (
          <div key={label} className="rounded-lg bg-surface p-4 shadow-ring">
            <p className="text-sm text-muted">{label}</p>
            <p className="mt-1 font-mono text-xl tabular-nums">{value}</p>
          </div>
        ))}
      </div>

      {run.diagnosis ? (
        <Panel className="mt-4">
          <p className="font-mono text-xs tracking-widest text-fail uppercase">Diagnosis</p>
          <h2 className="mt-2 text-xl font-semibold">{FAILURE_META[run.diagnosis.category].label}</h2>
          <p className="mt-2 text-sm">{run.diagnosis.summary}</p>
          <p className="mt-2 text-xs text-faint">{FAILURE_META[run.diagnosis.category].hint}</p>
          <p className="mt-3 font-mono text-xs text-muted">Matched by a fixed rule, not a model judge. No confidence score until rules are checked against labeled failures.</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {run.diagnosis.evidenceIds.map((id) => (
              <button
                key={id}
                type="button"
                onClick={() => setActiveId(id)}
                className="h-11 rounded-md bg-raised px-3 font-mono text-xs"
              >
                Evidence {id}
              </button>
            ))}
          </div>
        </Panel>
      ) : (
        <Panel className="mt-4">
          <h2 className="text-xl font-semibold">No failure to assert</h2>
          <p className="mt-2 text-sm text-muted">
            The independent grader passed
            {run.recoveredFrom
              ? ". The trace still shows the injected fault and the retry that cleared it."
              : ". Nothing in the rules contradicted the outcome."}
          </p>
        </Panel>
      )}

      <div className="mt-4 grid gap-4 lg:grid-cols-[1.3fr_0.7fr]">
        <Panel>
          <h2 className="text-sm font-semibold">Trace</h2>
          <p className="mt-1 text-xs text-faint">Parent events sit above their children. Highlighted rows are the diagnosis evidence.</p>
          <div className="mt-3">
            <TraceView events={run.events} evidenceIds={evidence} activeId={activeId} onActive={setActiveId} />
          </div>
        </Panel>
        <Panel>
          <h2 className="text-sm font-semibold">Grader {run.evaluation.graderVersion ?? GRADER_VERSION}</h2>
          <p className="mt-1 text-xs text-faint">
            {imported
              ? "Graded on import from the outcome the file reported and the trace. Nothing was assumed."
              : "Scoring is separate from the attempt. A new grader could re-read the same trace."}
          </p>
          <ul className="mt-3 flex flex-col gap-2">
            {run.evaluation.assertions.map((assertion) => {
              const skipped = assertion.detail.startsWith("Not evaluated");
              return (
                <li key={assertion.name} className="rounded-md bg-bg px-3 py-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm">{assertion.name}</span>
                    <Pill tone={skipped ? "neutral" : assertion.passed ? "pass" : "fail"}>
                      {skipped ? "Skipped" : assertion.passed ? "Pass" : "Fail"}
                    </Pill>
                  </div>
                  <p className="mt-1 text-xs text-muted">{assertion.detail}</p>
                </li>
              );
            })}
          </ul>
          {task ? (
            <p className="mt-4 text-xs text-faint">
              Task grader: {task.grader}
            </p>
          ) : null}
        </Panel>
      </div>
    </AppShell>
  );
}
