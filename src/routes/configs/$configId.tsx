import { useMemo, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { AppShell } from "@/components/shell";
import { AdapterPill, Button, controlClass, Field, PageHeader, Panel } from "@/components/bits";
import { SpecForm } from "@/components/spec-form";
import { specLines } from "@/lib/harness/spec-lines";
import { configHash } from "@/lib/harness/hash";
import { SUITES, withRuntime } from "@/lib/harness/data";
import { formatWhen } from "@/lib/harness/metrics";
import { useBench } from "@/lib/harness/store";

export const Route = createFileRoute("/configs/$configId")({
  component: ConfigEditor,
});

function ConfigEditor() {
  const { configId } = Route.useParams();
  const config = useBench((state) => state.configs.find((item) => item.id === configId));
  const saveVersion = useBench((state) => state.saveVersion);
  const latest = config?.versions[config.versions.length - 1];
  const freshDraft = () => (latest && config ? withRuntime(structuredClone(latest.spec), config.adapter) : undefined);
  const [selectedId, setSelectedId] = useState(latest?.id ?? "");
  const [draft, setDraft] = useState(freshDraft);
  const [note, setNote] = useState("");
  const [message, setMessage] = useState<string | null>(null);

  // Reset the editor when the harness, its adapter, or its latest version changes.
  // Adjusting state during render (not in an effect) avoids a render with stale state.
  const resetKey = `${config?.id}|${config?.adapter}|${latest?.id}`;
  const [seenKey, setSeenKey] = useState(resetKey);
  if (seenKey !== resetKey) {
    setSeenKey(resetKey);
    if (latest && config) {
      setSelectedId(latest.id);
      setDraft(freshDraft());
      setNote("");
    }
  }

  const selected = config?.versions.find((version) => version.id === selectedId) ?? latest;
  const draftHash = draft ? configHash(draft) : "";
  const dirty = draftHash && selected ? draftHash !== selected.hash : false;
  const suite = SUITES.find((item) => item.domain === config?.adapter);

  const selectedSpec = selected && config ? withRuntime(selected.spec, config.adapter) : undefined;
  const diff = useMemo(() => {
    if (!draft || !selectedSpec) return [];
    const current = specLines(draft);
    const base = specLines(selectedSpec);
    return current.filter((row, index) => row.value !== base[index]?.value);
  }, [draft, selectedSpec]);

  if (!config || !draft || !selected || !latest) {
    return (
      <AppShell>
        <PageHeader kicker="Configurations" title="Harness not found" lede="It is not in this workspace." />
      </AppShell>
    );
  }

  return (
    <AppShell>
      <PageHeader
        kicker="Harness"
        title={config.name}
        lede={config.description}
        action={<AdapterPill adapter={config.adapter} />}
      />
      <p className="mt-4 text-sm text-muted">
        Loading a version copies it into a draft. Saving appends a new version and leaves the old hash alone.
      </p>

      <div className="mt-6 grid gap-4 lg:grid-cols-[16rem_1fr]">
        <Panel className="h-fit">
          <h2 className="text-sm font-semibold">Versions</h2>
          <ul className="mt-3 flex flex-col gap-1">
            {[...config.versions].reverse().map((version) => (
              <li key={version.id}>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedId(version.id);
                    setDraft(withRuntime(structuredClone(version.spec), config.adapter));
                    setMessage(null);
                  }}
                  className={`flex h-11 w-full items-center justify-between rounded-md px-2 text-left text-sm ${
                    version.id === selected.id ? "bg-raised" : "hover:bg-raised"
                  }`}
                >
                  <span>v{version.version}</span>
                  <span className="font-mono text-xs text-faint">{version.hash.slice(0, 6)}</span>
                </button>
              </li>
            ))}
          </ul>
        </Panel>

        <div className="flex flex-col gap-4">
          <Panel>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-mono text-xs text-faint">
                Draft from v{selected.version} · {formatWhen(selected.createdAt)} · {dirty ? "unsaved" : "matches this version"}
              </p>
              {suite ? (
                <Link
                  to="/experiments/new"
                  search={{ suite: suite.id, versions: latest.id }}
                  className="text-sm text-brass"
                >
                  Run latest version
                </Link>
              ) : null}
            </div>
            <p className="mt-2 text-sm text-muted">{selected.note}</p>
            <div className="mt-4">
              <SpecForm adapter={config.adapter} spec={draft} onChange={setDraft} />
            </div>
            <div className="mt-6 grid gap-3 md:grid-cols-[1fr_auto] md:items-end">
              <Field label="Note for the new version">
                <input
                  className={controlClass}
                  value={note}
                  placeholder="What changed, and why"
                  onChange={(event) => setNote(event.target.value)}
                />
              </Field>
              <Button
                type="button"
                onClick={() => {
                  const result = saveVersion(config.id, draft, note);
                  setMessage(result.ok ? "Saved as a new version." : result.reason);
                  if (result.ok) setNote("");
                }}
              >
                Save immutable version
              </Button>
            </div>
            {message ? <p className="mt-3 text-sm text-muted">{message}</p> : null}
          </Panel>

          <div className="grid gap-4 lg:grid-cols-2">
            <Panel>
              <h2 className="text-sm font-semibold">Draft spec</h2>
              <dl className="mt-3 font-mono text-xs">
                {specLines(draft).map((row) => (
                  <div key={row.key} className="grid grid-cols-[9rem_1fr] gap-2 border-t border-line py-2">
                    <dt className="text-faint">{row.key}</dt>
                    <dd className="break-words">{row.value}</dd>
                  </div>
                ))}
              </dl>
            </Panel>
            <Panel>
              <h2 className="text-sm font-semibold">Diff against v{selected.version}</h2>
              {diff.length === 0 ? (
                <p className="mt-3 text-sm text-muted">No changes yet.</p>
              ) : (
                <ul className="mt-3 flex flex-col gap-2 text-sm">
                  {diff.map((row) => (
                    <li key={row.key} className="rounded-md bg-bg px-3 py-2">
                      <span className="text-muted">{row.key}</span>
                      <span className="mt-1 block font-mono text-xs">{row.value}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          </div>
        </div>
      </div>
    </AppShell>
  );
}
