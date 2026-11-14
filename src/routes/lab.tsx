import { useMemo, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { AppShell } from "@/components/shell";
import { Button, controlClass, Field, PageHeader, Panel, Pill } from "@/components/bits";
import { FAILURE_META, INJECTION_META, INJECTIONS } from "@/lib/harness/catalog";
import { runnableSuites } from "@/lib/harness/data";
import { useBench } from "@/lib/harness/store";
import type { Injection } from "@/lib/harness/types";

export const Route = createFileRoute("/lab")({
  component: LabPage,
});

const PRESETS: { label: string; versionId: string; taskId: string; injection: Exclude<Injection, "none"> }[] = [
  { label: "Chat loop · tool error", versionId: "hv_chat_v1", taskId: "g_faq", injection: "tool_error" },
  { label: "Retrieval harness · same fault", versionId: "hv_retrieval_v1", taskId: "g_faq", injection: "tool_error" },
  { label: "Generation-only · red tests", versionId: "hv_generation_v1", taskId: "c_parser", injection: "test_failure" },
  { label: "Verify-and-repair · red tests", versionId: "hv_verify_v1", taskId: "c_parser", injection: "test_failure" },
];

function LabPage() {
  const configs = useBench((state) => state.configs);
  const customTasks = useBench((state) => state.customTasks);
  const labRuns = useBench((state) => state.labRuns);
  const runLab = useBench((state) => state.runLab);
  const versions = configs.flatMap((config) => config.versions.map((version) => ({ config, version })));
  const tasks = runnableSuites(customTasks).flatMap((suite) => suite.tasks.map((task) => ({ suite, task })));
  const [versionId, setVersionId] = useState("hv_chat_v1");
  const [taskId, setTaskId] = useState("g_faq");
  const [injection, setInjection] = useState<Exclude<Injection, "none">>("tool_error");
  const [lastId, setLastId] = useState<string | null>(null);

  const entry = useMemo(() => labRuns.find((item) => item.run.id === lastId) ?? null, [labRuns, lastId]);
  const run = entry?.run ?? null;
  const usedInjection = entry?.injection ?? injection;
  const expects = INJECTION_META[usedInjection].expects;
  const verdict = !run
    ? null
    : run.evaluation.passed && run.recoveredFrom === usedInjection
      ? "recovered"
      : run.diagnosis?.category === expects
        ? "matched"
        : "other";

  return (
    <AppShell>
      <PageHeader
        kicker="Failure lab"
        title="Inject a fault. See who notices."
        lede="Tool errors, hangs, malformed payloads, empty context, and a red test suite. The diagnosis should name that fault, or show the retry that cleared it."
      />
      <div className="mt-4 flex flex-wrap gap-2">
        {PRESETS.map((preset) => (
          <button
            key={preset.label}
            type="button"
            className="h-11 rounded-md bg-raised px-3 text-sm"
            onClick={() => {
              setVersionId(preset.versionId);
              setTaskId(preset.taskId);
              setInjection(preset.injection);
            }}
          >
            {preset.label}
          </button>
        ))}
      </div>

      <form
        className="mt-6 grid gap-4 lg:grid-cols-[1fr_1fr]"
        onSubmit={(event) => {
          event.preventDefault();
          const id = runLab({ versionId, taskId, injection });
          setLastId(id);
        }}
      >
        <Panel>
          <div className="flex flex-col gap-4">
            <Field label="Harness version">
              <select className={controlClass} value={versionId} onChange={(event) => setVersionId(event.target.value)}>
                {versions.map(({ config, version }) => (
                  <option key={version.id} value={version.id}>
                    {config.name} v{version.version}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Task">
              <select className={controlClass} value={taskId} onChange={(event) => setTaskId(event.target.value)}>
                {tasks.map(({ task }) => (
                  <option key={task.id} value={task.id}>
                    {task.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Fault" hint={INJECTION_META[injection].detail}>
              <select
                className={controlClass}
                value={injection}
                onChange={(event) => setInjection(event.target.value as Exclude<Injection, "none">)}
              >
                {INJECTIONS.map((id) => (
                  <option key={id} value={id}>
                    {INJECTION_META[id].label}
                  </option>
                ))}
              </select>
            </Field>
            <div>
              <Button type="submit">Run one attempt</Button>
            </div>
          </div>
        </Panel>
        <Panel>
          {!run || !verdict ? (
            <p className="text-sm text-muted">
              Start with the chat loop and a tool error. Then run the same fault on the retrieval harness. The second one is allowed to retry.
            </p>
          ) : (
            <div>
              <div className="flex flex-wrap gap-2">
                <Pill tone={run.evaluation.passed ? "pass" : "fail"}>{run.evaluation.passed ? "Passed" : "Failed"}</Pill>
                {run.diagnosis ? <Pill tone="fail">{FAILURE_META[run.diagnosis.category].label}</Pill> : <Pill tone="pass">No failure</Pill>}
              </div>
              <p className="mt-3 text-sm">
                {verdict === "recovered"
                  ? "Recovered. The fault is in the trace, and the independent grader still passed."
                  : verdict === "matched"
                    ? `Diagnosis matches the injected fault: ${FAILURE_META[expects].label.toLowerCase()}.`
                    : `The decisive failure is ${run.diagnosis ? FAILURE_META[run.diagnosis.category].label.toLowerCase() : "absent"}, not the injected ${INJECTION_META[usedInjection].label.toLowerCase()}. An earlier check won.`}
              </p>
              {run.diagnosis ? <p className="mt-2 text-sm text-muted">{run.diagnosis.summary}</p> : null}
              <Link to="/runs/$runId" params={{ runId: run.id }} className="mt-4 inline-flex h-11 items-center text-sm text-brass">
                Open the full trace
              </Link>
            </div>
          )}
        </Panel>
      </form>

      {labRuns.length > 0 ? (
        <section className="mt-8">
          <h2 className="text-lg font-semibold">Recent injections</h2>
          <ul className="mt-3 flex flex-col gap-2">
            {labRuns.map((item) => (
              <li key={item.id}>
                <Link
                  to="/runs/$runId"
                  params={{ runId: item.run.id }}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-surface px-4 py-3 shadow-ring"
                >
                  <span className="text-sm">
                    {item.run.configName} · {INJECTION_META[item.injection].label}
                  </span>
                  <Pill tone={item.run.evaluation.passed ? "pass" : "fail"}>
                    {item.run.evaluation.passed ? "Passed" : item.run.diagnosis ? FAILURE_META[item.run.diagnosis.category].label : "Failed"}
                  </Pill>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </AppShell>
  );
}
