import { useMemo, useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { AppShell } from "@/components/shell";
import { Button, controlClass, Field, PageHeader, Panel } from "@/components/bits";
import { INJECTION_META, INJECTIONS } from "@/lib/harness/catalog";
import { runnableSuites } from "@/lib/harness/data";
import { useBench } from "@/lib/harness/store";
import type { Injection } from "@/lib/harness/types";
import { cn } from "@/lib/cn";

type Search = { suite?: string; versions?: string };

export const Route = createFileRoute("/experiments/new")({
  validateSearch: (search: Record<string, unknown>): Search => ({
    suite: typeof search.suite === "string" ? search.suite : undefined,
    versions: typeof search.versions === "string" ? search.versions : undefined,
  }),
  component: NewExperimentPage,
});

function NewExperimentPage() {
  const search = Route.useSearch();
  const configs = useBench((state) => state.configs);
  const customTasks = useBench((state) => state.customTasks);
  const runExperiment = useBench((state) => state.runExperiment);
  const navigate = useNavigate();
  const suites = runnableSuites(customTasks);
  const initialSuite = suites.some((suite) => suite.id === search.suite) ? search.suite! : "suite_coding";
  const [suiteId, setSuiteId] = useState(initialSuite);
  const suite = suites.find((item) => item.id === suiteId) ?? suites[0];
  const versions = useMemo(
    () =>
      configs
        .filter((config) => config.adapter === suite.domain)
        .flatMap((config) => config.versions.map((version) => ({ config, version }))),
    [configs, suite.domain],
  );
  const [picked, setPicked] = useState<string[]>(() => {
    const requested = (search.versions ?? "").split(",").filter(Boolean);
    const allowed = new Set(
      configs
        .filter((config) => config.adapter === (suites.find((item) => item.id === initialSuite)?.domain ?? "coding_agent"))
        .flatMap((config) => config.versions.map((version) => version.id)),
    );
    const valid = requested.filter((id) => allowed.has(id));
    if (valid.length >= 2) return valid;
    return [...allowed].slice(0, 2);
  });
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const [seed, setSeed] = useState(7);
  const [repeats, setRepeats] = useState(1);
  const [injection, setInjection] = useState<Injection>("none");
  const [error, setError] = useState<string | null>(null);

  const chooseSuite = (id: string) => {
    const next = suites.find((item) => item.id === id);
    if (!next) return;
    setSuiteId(id);
    const ids = configs
      .filter((config) => config.adapter === next.domain)
      .flatMap((config) => config.versions.map((version) => version.id));
    setPicked(ids.slice(0, 2));
  };

  return (
    <AppShell>
      <PageHeader
        kicker="New experiment"
        title="Pin the tasks. Vary the harness."
        lede="Pick one suite and at least two saved versions. Optional faults apply to every task so you can see who recovers."
      />
      <form
        className="mt-6 flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (picked.length < 2) {
            setError("Choose at least two versions. A single harness is a run, not a comparison.");
            return;
          }
          const id = runExperiment({
            name: name || `${suite.name} comparison`,
            note,
            suiteId: suite.id,
            versionIds: picked,
            seed,
            repeats,
            injection,
          });
          void navigate({ to: "/experiments/$experimentId", params: { experimentId: id } });
        }}
      >
        <Panel>
          <Field label="Name">
            <input className={controlClass} value={name} placeholder={`${suite.name} comparison`} onChange={(event) => setName(event.target.value)} />
          </Field>
          <div className="mt-4">
            <Field label="Note">
              <input className={controlClass} value={note} placeholder="What question is this run answering?" onChange={(event) => setNote(event.target.value)} />
            </Field>
          </div>
        </Panel>

        <Panel>
          <p className="text-sm text-muted">Suite</p>
          <div className="mt-3 grid gap-2 md:grid-cols-2">
            {suites.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => chooseSuite(item.id)}
                className={cn(
                  "rounded-md p-3 text-left",
                  item.id === suite.id ? "bg-brass text-brass-ink" : "bg-raised text-fg",
                )}
              >
                <span className="block text-sm font-medium">{item.name}</span>
                <span className={cn("mt-1 block text-xs", item.id === suite.id ? "text-brass-ink/80" : "text-muted")}>
                  {item.tasks.length} {item.tasks.length === 1 ? "task" : "tasks"}
                </span>
              </button>
            ))}
          </div>
        </Panel>

        <Panel>
          <p className="text-sm text-muted">Versions</p>
          <ul className="mt-3 grid gap-2 md:grid-cols-2">
            {versions.map(({ config, version }) => {
              const on = picked.includes(version.id);
              return (
                <li key={version.id}>
                  <button
                    type="button"
                    aria-pressed={on}
                    onClick={() =>
                      setPicked((current) =>
                        current.includes(version.id) ? current.filter((id) => id !== version.id) : [...current, version.id],
                      )
                    }
                    className={cn(
                      "flex h-auto min-h-11 w-full flex-col items-start rounded-md px-3 py-3 text-left",
                      on ? "bg-brass text-brass-ink" : "bg-raised",
                    )}
                  >
                    <span className="text-sm font-medium">
                      {config.name} · v{version.version}
                    </span>
                    <span className={cn("mt-1 font-mono text-xs", on ? "text-brass-ink/80" : "text-faint")}>
                      {version.hash} · {version.spec.context.strategy}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </Panel>

        <Panel>
          <div className="grid gap-4 md:grid-cols-3">
            <Field label="Seed" hint="The first pass does not use this for pass or fail. Later repeats do.">
              <input
                className={controlClass}
                type="number"
                min={1}
                max={9999}
                value={seed}
                onChange={(event) => setSeed(Number(event.target.value) || 1)}
              />
            </Field>
            <Field label="Repeats" hint="Extra passes move a result only when that harness temperature is above zero. Latency moves either way.">
              <input
                className={controlClass}
                type="number"
                min={1}
                max={5}
                value={repeats}
                onChange={(event) => setRepeats(Math.max(1, Math.min(5, Number(event.target.value) || 1)))}
              />
            </Field>
            <Field label="Inject a fault on every task" hint="Leave this off to use only the faults already baked into tasks.">
              <select
                className={controlClass}
                value={injection}
                onChange={(event) => setInjection(event.target.value as Injection)}
              >
                <option value="none">None</option>
                {INJECTIONS.map((id) => (
                  <option key={id} value={id}>
                    {INJECTION_META[id].label}
                  </option>
                ))}
              </select>
            </Field>
          </div>
        </Panel>

        {error ? <p className="text-sm text-fail">{error}</p> : null}
        <div>
          <Button type="submit">Run comparison</Button>
        </div>
      </form>
    </AppShell>
  );
}
