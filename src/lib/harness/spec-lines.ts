import { PROGRAM_LABEL } from "./catalog";
import type { HarnessSpec } from "./types";

/** One row per spec field, in display order. Used to diff a draft against a saved version. */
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
