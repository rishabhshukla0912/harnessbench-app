/**
 * Unified entry point for importing external production traces into HarnessBench runs v1.
 *
 * Supported formats:
 * - causekeel: CauseKeel trace document v1 (docs/trace-schema.v1.json)
 * - langfuse: Langfuse exported JSON traces and observations
 * - otel: OpenTelemetry OTLP/JSON exported spans
 */

import { importCauseKeelArm, importCauseKeelTraces, isCauseKeelTrace } from "./causekeel.ts";
import { importLangfuseArm, importLangfuseTraces, isLangfuseExport } from "./langfuse.ts";
import { importOtelArm, importOtelTraces, isOtelExport } from "./otel.ts";
import type {
  ArmImportOptions,
  ImportedArm,
  TraceFormat,
  TraceImportOptions,
  TraceImportResult,
} from "./types.ts";

export {
  buildRunsFile,
  validateRunsFile,
  type ArmImportOptions,
  type ImportedArm,
  type NormalizedArmRun,
  type TraceFormat,
  type TraceImportOptions,
  type TraceImportResult,
} from "./types.ts";
export { importCauseKeelArm, importCauseKeelTraces, isCauseKeelTrace } from "./causekeel.ts";
export { importLangfuseArm, importLangfuseTraces, isLangfuseExport } from "./langfuse.ts";
export { importOtelArm, importOtelTraces, isOtelExport } from "./otel.ts";

export function detectTraceFormat(raw: unknown): TraceFormat | null {
  if (isOtelExport(raw)) return "otel";
  if (isCauseKeelTrace(raw)) return "causekeel";
  if (isLangfuseExport(raw)) return "langfuse";
  return null;
}

export function importTraceArm(
  raw: unknown,
  format: TraceFormat | "auto" = "auto",
  options: ArmImportOptions = {},
): ImportedArm | { error: string } {
  const resolved = format === "auto" ? detectTraceFormat(raw) : format;
  if (!resolved) {
    return {
      error: "Could not detect trace format. Pass --format causekeel, langfuse, or otel.",
    };
  }
  switch (resolved) {
    case "causekeel":
      return importCauseKeelArm(raw, options);
    case "langfuse":
      return importLangfuseArm(raw, options);
    case "otel":
      return importOtelArm(raw, options);
  }
}

export function importTraces(
  inputs: unknown[],
  options: TraceImportOptions = {},
): TraceImportResult {
  if (inputs.length === 0) return { error: "No trace inputs provided." };
  const format =
    options.format && options.format !== "auto"
      ? options.format
      : detectTraceFormat(inputs[0]);
  if (!format) {
    return {
      error: "Could not detect trace format. Pass --format causekeel, langfuse, or otel.",
    };
  }
  switch (format) {
    case "causekeel":
      return importCauseKeelTraces(inputs, options);
    case "langfuse":
      return importLangfuseTraces(inputs, options);
    case "otel":
      return importOtelTraces(inputs, options);
  }
}
