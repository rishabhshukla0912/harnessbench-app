import { useState } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { AppShell } from "@/components/shell";
import { AdapterPill, Button, Field, PageHeader, Panel, controlClass } from "@/components/bits";
import { ADAPTER_LABEL, CONTEXT_OPTIONS } from "@/lib/harness/catalog";
import { useBench } from "@/lib/harness/store";
import type { AdapterType } from "@/lib/harness/types";

export const Route = createFileRoute("/configs/")({
  component: ConfigsPage,
});

function ConfigsPage() {
  const configs = useBench((state) => state.configs);
  const createConfig = useBench((state) => state.createConfig);
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [adapter, setAdapter] = useState<AdapterType>("coding_agent");
  const [description, setDescription] = useState("");

  return (
    <AppShell>
      <PageHeader
        kicker="Configurations"
        title="Versioned harnesses"
        lede="A harness is the loop, tools, context, budgets, and checks around a model. Versions are immutable. Experiments pin a hash."
        action={
          <Button type="button" onClick={() => setOpen((value) => !value)}>
            {open ? "Close" : "New harness"}
          </Button>
        }
      />

      {open ? (
        <Panel className="mt-6">
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              const id = createConfig({ name, adapter, description });
              void navigate({ to: "/configs/$configId", params: { configId: id } });
            }}
          >
            <div className="grid gap-4 md:grid-cols-2">
              <Field label="Name">
                <input className={controlClass} value={name} onChange={(event) => setName(event.target.value)} required />
              </Field>
              <Field label="Adapter">
                <select
                  className={controlClass}
                  value={adapter}
                  onChange={(event) => setAdapter(event.target.value as AdapterType)}
                >
                  <option value="general_agent">{ADAPTER_LABEL.general_agent}</option>
                  <option value="coding_agent">{ADAPTER_LABEL.coding_agent}</option>
                </select>
              </Field>
            </div>
            <Field label="What this harness is for">
              <input className={controlClass} value={description} onChange={(event) => setDescription(event.target.value)} />
            </Field>
            <div>
              <Button type="submit">Create and edit</Button>
            </div>
          </form>
        </Panel>
      ) : null}

      <div className="mt-6 grid gap-4 lg:grid-cols-2">
        {configs.map((config) => {
          const latest = config.versions[config.versions.length - 1];
          const context = CONTEXT_OPTIONS.find((item) => item.id === latest.spec.context.strategy)?.label;
          return (
            <Link
              key={config.id}
              to="/configs/$configId"
              params={{ configId: config.id }}
              className="rounded-lg bg-surface p-4 shadow-ring transition-colors hover:bg-raised md:p-5"
            >
              <div className="flex items-start justify-between gap-3">
                <h2 className="text-lg font-semibold">{config.name}</h2>
                <AdapterPill adapter={config.adapter} />
              </div>
              <p className="mt-2 text-sm text-muted">{config.description}</p>
              <p className="mt-4 font-mono text-xs text-faint">
                v{latest.version} · {latest.hash} · {context} · {latest.spec.tools.length} tools ·{" "}
                {config.versions.length} saved
              </p>
            </Link>
          );
        })}
      </div>
    </AppShell>
  );
}
