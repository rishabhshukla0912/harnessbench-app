import { CONTEXT_OPTIONS, PROGRAM_LABEL, TOOL_CATALOG } from "@/lib/harness/catalog";
import type { AdapterProgram, AdapterType, HarnessSpec } from "@/lib/harness/types";
import { cn } from "@/lib/cn";
import { controlClass, Field } from "./bits";

export function SpecForm({
  adapter,
  spec,
  onChange,
}: {
  adapter: AdapterType;
  spec: HarnessSpec;
  onChange: (next: HarnessSpec) => void;
}) {
  const setTools = (id: string) => {
    const tools = spec.tools.includes(id) ? spec.tools.filter((tool) => tool !== id) : [...spec.tools, id];
    onChange({ ...spec, tools });
  };
  const runtime = spec.runtime ?? {
    program: (adapter === "coding_agent" ? "coding_loop" : "general_loop") as AdapterProgram,
    script: "",
  };

  return (
    <div className="flex flex-col gap-6">
      <Field
        label="Adapter program"
        hint="The program writes the trace. It never reads the task checklist. A script is one command per line: call tool_id, read, patch, test, repair, answer."
      >
        <select
          className={controlClass}
          value={runtime.program}
          onChange={(event) =>
            onChange({
              ...spec,
              runtime: { program: event.target.value as AdapterProgram, script: runtime.script },
            })
          }
        >
          {(Object.keys(PROGRAM_LABEL) as AdapterProgram[]).map((id) => (
            <option key={id} value={id}>
              {PROGRAM_LABEL[id]}
            </option>
          ))}
        </select>
      </Field>
      {runtime.program === "script" ? (
        <Field label="Script" hint="Leave this empty to fall back to the track's default loop. A script that never patches can fail a patch check with no single cause in the trace.">
          <textarea
            className="min-h-36 w-full rounded-md border border-field-line bg-bg px-3 py-2 font-mono text-sm text-fg focus-visible:border-brass"
            value={runtime.script}
            spellCheck={false}
            placeholder={"read\npatch\ntest\nrepair"}
            onChange={(event) => onChange({ ...spec, runtime: { program: "script", script: event.target.value } })}
          />
        </Field>
      ) : null}

      <div className="grid gap-4 md:grid-cols-2">
        <Field label="Provider">
          <input
            className={controlClass}
            value={spec.model.provider}
            onChange={(event) => onChange({ ...spec, model: { ...spec.model, provider: event.target.value } })}
          />
        </Field>
        <Field label="Model">
          <input
            className={controlClass}
            value={spec.model.modelId}
            onChange={(event) => onChange({ ...spec, model: { ...spec.model, modelId: event.target.value } })}
          />
        </Field>
      </div>

      <Slider
        label="Temperature"
        value={spec.model.temperature}
        min={0}
        max={1}
        step={0.1}
        display={spec.model.temperature.toFixed(1)}
        onChange={(value) => onChange({ ...spec, model: { ...spec.model, temperature: value } })}
      />
      <Slider
        label="Max steps"
        value={spec.execution.maxSteps}
        min={3}
        max={30}
        step={1}
        display={String(spec.execution.maxSteps)}
        onChange={(value) => onChange({ ...spec, execution: { ...spec.execution, maxSteps: value } })}
      />
      <Slider
        label="Max retries"
        value={spec.execution.maxRetries}
        min={0}
        max={5}
        step={1}
        display={String(spec.execution.maxRetries)}
        onChange={(value) => onChange({ ...spec, execution: { ...spec.execution, maxRetries: value } })}
      />
      <Slider
        label="Timeout (seconds)"
        value={spec.execution.timeoutSeconds}
        min={30}
        max={1200}
        step={30}
        display={String(spec.execution.timeoutSeconds)}
        onChange={(value) => onChange({ ...spec, execution: { ...spec.execution, timeoutSeconds: value } })}
      />
      <Slider
        label="Cost cap (USD), flagged after the run"
        value={spec.execution.maxCostUsd}
        min={0.05}
        max={2}
        step={0.05}
        display={spec.execution.maxCostUsd.toFixed(2)}
        onChange={(value) => onChange({ ...spec, execution: { ...spec.execution, maxCostUsd: round(value, 2) } })}
      />

      <Field label="Context strategy" hint={CONTEXT_OPTIONS.find((item) => item.id === spec.context.strategy)?.detail}>
        <select
          className={controlClass}
          value={spec.context.strategy}
          onChange={(event) =>
            onChange({
              ...spec,
              context: { strategy: event.target.value as HarnessSpec["context"]["strategy"] },
            })
          }
        >
          {CONTEXT_OPTIONS.map((option) => (
            <option key={option.id} value={option.id}>
              {option.label}
            </option>
          ))}
        </select>
      </Field>

      <div>
        <p className="mb-2 text-sm text-muted">Tools</p>
        <div className="flex flex-wrap gap-2">
          {TOOL_CATALOG[adapter].map((tool) => {
            const on = spec.tools.includes(tool.id);
            return (
              <button
                key={tool.id}
                type="button"
                aria-pressed={on}
                onClick={() => setTools(tool.id)}
                className={cn(
                  "h-11 rounded-md px-3 text-sm",
                  on ? "bg-brass text-brass-ink" : "bg-raised text-fg",
                )}
              >
                {tool.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="grid gap-2 md:grid-cols-2">
        <Toggle
          label="Run acceptance tests"
          on={spec.verification.runAcceptanceTests}
          onClick={() =>
            onChange({
              ...spec,
              verification: { ...spec.verification, runAcceptanceTests: !spec.verification.runAcceptanceTests },
            })
          }
        />
        <Toggle
          label="Require a test report"
          on={spec.verification.requireTestReport}
          onClick={() =>
            onChange({
              ...spec,
              verification: { ...spec.verification, requireTestReport: !spec.verification.requireTestReport },
            })
          }
        />
        <Toggle
          label="Schema-check tool results"
          on={spec.verification.schemaCheck}
          onClick={() =>
            onChange({
              ...spec,
              verification: { ...spec.verification, schemaCheck: !spec.verification.schemaCheck },
            })
          }
        />
        <Toggle
          label="Require cited evidence"
          on={spec.verification.evidenceRequired}
          onClick={() =>
            onChange({
              ...spec,
              verification: { ...spec.verification, evidenceRequired: !spec.verification.evidenceRequired },
            })
          }
        />
        <Toggle
          label="Stop on first error"
          on={spec.control.stopOnError}
          onClick={() => onChange({ ...spec, control: { ...spec.control, stopOnError: !spec.control.stopOnError } })}
        />
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Field label="Sandbox">
          <select
            className={controlClass}
            value={spec.security.sandbox}
            onChange={(event) =>
              onChange({
                ...spec,
                security: { ...spec.security, sandbox: event.target.value as HarnessSpec["security"]["sandbox"] },
              })
            }
          >
            <option value="none">None</option>
            <option value="disposable">Disposable</option>
          </select>
        </Field>
        <Field label="Network">
          <select
            className={controlClass}
            value={spec.security.networkAccess}
            onChange={(event) =>
              onChange({
                ...spec,
                security: {
                  ...spec.security,
                  networkAccess: event.target.value as HarnessSpec["security"]["networkAccess"],
                },
              })
            }
          >
            <option value="none">None</option>
            <option value="restricted">Restricted</option>
            <option value="open">Open</option>
          </select>
        </Field>
      </div>
    </div>
  );
}

function Slider({
  label,
  value,
  min,
  max,
  step,
  display,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  display: string;
  onChange: (value: number) => void;
}) {
  return (
    <label className="block">
      <span className="mb-1 flex items-center justify-between text-sm text-muted">
        {label}
        <span className="font-mono text-fg tabular-nums">{display}</span>
      </span>
      <span className="flex h-11 items-center">
        <input
          type="range"
          className="w-full accent-brass"
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={(event) => onChange(Number(event.target.value))}
        />
      </span>
    </label>
  );
}

function Toggle({ label, on, onClick }: { label: string; on: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className="flex h-11 items-center justify-between gap-3 rounded-md bg-raised px-3 text-left text-sm"
    >
      <span>{label}</span>
      <span className={cn("font-mono text-xs tracking-wide uppercase", on ? "text-brass" : "text-faint")}>
        {on ? "On" : "Off"}
      </span>
    </button>
  );
}

function round(value: number, places: number): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

export function specLines(spec: HarnessSpec): { key: string; value: string }[] {
  return [
    { key: "model", value: `${spec.model.provider} / ${spec.model.modelId}` },
    { key: "temperature", value: spec.model.temperature.toFixed(1) },
    { key: "max steps", value: String(spec.execution.maxSteps) },
    { key: "max retries", value: String(spec.execution.maxRetries) },
    { key: "timeout", value: `${spec.execution.timeoutSeconds}s` },
    { key: "cost cap", value: `$${spec.execution.maxCostUsd.toFixed(2)}` },
    { key: "context", value: spec.context.strategy },
    { key: "tools", value: spec.tools.length ? spec.tools.join(", ") : "(none)" },
    { key: "acceptance tests", value: onOff(spec.verification.runAcceptanceTests) },
    { key: "test report", value: onOff(spec.verification.requireTestReport) },
    { key: "schema check", value: onOff(spec.verification.schemaCheck) },
    { key: "evidence", value: onOff(spec.verification.evidenceRequired) },
    { key: "stop on error", value: onOff(spec.control.stopOnError) },
    { key: "sandbox", value: spec.security.sandbox },
    { key: "network", value: spec.security.networkAccess },
    { key: "program", value: PROGRAM_LABEL[spec.runtime?.program ?? "general_loop"] },
    {
      key: "script",
      value:
        spec.runtime?.program === "script"
          ? spec.runtime.script.trim() || "(empty, uses the default loop)"
          : "not used",
    },
  ];
}

function onOff(value: boolean): string {
  return value ? "on" : "off";
}
