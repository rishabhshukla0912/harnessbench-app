/**
 * Langfuse exported JSON traces and observations to HarnessBench runs v1.
 *
 * Accepts:
 * - An array of Langfuse trace objects (each optionally containing observations and scores)
 * - { data: [...traces] } (Langfuse REST API list response)
 * - { traces: [...], observations?: [...], scores?: [...] } (split export linked by traceId)
 * - A single Langfuse trace object
 */

import {
  buildRunsFile,
  clampString,
  inferErrorKind,
  LIMITS,
  scorePassed,
  slugify,
  taskIdFromQuery,
  type ArmImportOptions,
  type ImportedArm,
  type NormalizedArmRun,
  type RunCheck,
  type RunEvent,
  type RunOutcome,
  type TraceImportOptions,
  type TraceImportResult,
} from "./types.ts";

type Json = Record<string, unknown>;

function asRecord(value: unknown): Json | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : null;
}

function isLangfuseTraceObj(value: unknown): boolean {
  const rec = asRecord(value);
  if (!rec) return false;
  if (typeof rec.id !== "string" || !rec.id.trim()) return false;
  // Distinguish from CauseKeel (which has query+spans) and OTel (resourceSpans/spanId).
  if (Array.isArray(rec.spans) && typeof rec.query === "string") return false;
  if (typeof rec.spanId === "string" || Array.isArray(rec.resourceSpans)) return false;
  return (
    Array.isArray(rec.observations) ||
    Array.isArray(rec.scores) ||
    typeof rec.timestamp === "string" ||
    "input" in rec ||
    "output" in rec ||
    typeof rec.release === "string"
  );
}

export function isLangfuseExport(raw: unknown): boolean {
  if (Array.isArray(raw) && raw.length > 0) return isLangfuseTraceObj(raw[0]);
  const rec = asRecord(raw);
  if (!rec) return false;
  if (Array.isArray(rec.data) && rec.data.length > 0) return isLangfuseTraceObj(rec.data[0]);
  if (Array.isArray(rec.traces) && rec.traces.length > 0) return isLangfuseTraceObj(rec.traces[0]);
  return isLangfuseTraceObj(rec);
}

type ExtractedLangfuse = {
  traces: Json[];
  observationsByTrace: Map<string, Json[]>;
  scoresByTrace: Map<string, Json[]>;
};

function extractLangfuse(raw: unknown): ExtractedLangfuse | { error: string } {
  let traces: Json[] = [];
  const observationsByTrace = new Map<string, Json[]>();
  const scoresByTrace = new Map<string, Json[]>();

  if (Array.isArray(raw)) {
    if (raw.length === 0) return { error: "Langfuse trace array is empty." };
    for (let i = 0; i < raw.length; i++) {
      if (!isLangfuseTraceObj(raw[i])) {
        return { error: `Langfuse trace[${i}] is missing a valid string id or trace fields.` };
      }
      traces.push(raw[i] as Json);
    }
  } else {
    const rec = asRecord(raw);
    if (!rec) return { error: "Input is not a valid Langfuse JSON export." };
    if (Array.isArray(rec.data)) {
      if (rec.data.length === 0) return { error: "Langfuse data array is empty." };
      for (let i = 0; i < rec.data.length; i++) {
        if (!isLangfuseTraceObj(rec.data[i])) {
          return { error: `Langfuse data[${i}] is not a valid trace object.` };
        }
        traces.push(rec.data[i] as Json);
      }
    } else if (Array.isArray(rec.traces)) {
      if (rec.traces.length === 0) return { error: "Langfuse traces array is empty." };
      for (let i = 0; i < rec.traces.length; i++) {
        if (!isLangfuseTraceObj(rec.traces[i])) {
          return { error: `Langfuse traces[${i}] is not a valid trace object.` };
        }
        traces.push(rec.traces[i] as Json);
      }
      if (Array.isArray(rec.observations)) {
        for (const item of rec.observations) {
          const obs = asRecord(item);
          if (obs && typeof obs.traceId === "string") {
            const list = observationsByTrace.get(obs.traceId) ?? [];
            list.push(obs);
            observationsByTrace.set(obs.traceId, list);
          }
        }
      }
      if (Array.isArray(rec.scores)) {
        for (const item of rec.scores) {
          const sc = asRecord(item);
          if (sc && typeof sc.traceId === "string") {
            const list = scoresByTrace.get(sc.traceId) ?? [];
            list.push(sc);
            scoresByTrace.set(sc.traceId, list);
          }
        }
      }
    } else if (isLangfuseTraceObj(rec)) {
      traces = [rec];
    } else {
      return { error: "Input is not a valid Langfuse JSON export." };
    }
  }

  return { traces, observationsByTrace, scoresByTrace };
}

function textFromUnknown(value: unknown, max: number): string | undefined {
  if (typeof value === "string") return clampString(value, max);
  const rec = asRecord(value);
  if (rec) {
    for (const key of ["answer", "text", "content", "output", "response", "query", "prompt", "message"]) {
      if (typeof rec[key] === "string" && rec[key].trim()) {
        return rec[key].trim().slice(0, max);
      }
    }
  }
  if (value !== undefined && value !== null) {
    try {
      return JSON.stringify(value).slice(0, max);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function parseMs(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

function tokensFromObservation(obs: Json): number | undefined {
  const usage = asRecord(obs.usage) ?? asRecord(obs.usageDetails);
  if (!usage) return undefined;
  const total =
    typeof usage.total === "number"
      ? usage.total
      : typeof usage.totalTokens === "number"
        ? usage.totalTokens
        : undefined;
  if (total !== undefined && Number.isFinite(total)) return total;
  const input =
    typeof usage.input === "number"
      ? usage.input
      : typeof usage.promptTokens === "number"
        ? usage.promptTokens
        : 0;
  const output =
    typeof usage.output === "number"
      ? usage.output
      : typeof usage.completionTokens === "number"
        ? usage.completionTokens
        : 0;
  const sum = input + output;
  return sum > 0 ? sum : undefined;
}

function harnessTagOf(trace: Json): string {
  const meta = asRecord(trace.metadata);
  const fromMeta =
    clampString(meta?.harness, LIMITS.id) ??
    clampString(meta?.variant, LIMITS.id) ??
    clampString(meta?.configName, LIMITS.id);
  return (
    fromMeta ??
    clampString(trace.release, LIMITS.id) ??
    clampString(trace.version, LIMITS.id) ??
    "langfuse"
  );
}

function convertLangfuseTrace(
  trace: Json,
  extraObservations: Json[],
  extraScores: Json[],
  options: ArmImportOptions = {},
): NormalizedArmRun {
  const meta = asRecord(trace.metadata);
  const inputObj = asRecord(trace.input);
  const inputText = textFromUnknown(trace.input, 500);
  const traceName = clampString(trace.name, LIMITS.name);

  const explicitTaskId =
    clampString(meta?.taskId, LIMITS.id) ??
    clampString(meta?.task, LIMITS.id) ??
    clampString(inputObj?.taskId, LIMITS.id);
  const taskId =
    explicitTaskId ??
    (traceName ? slugify(traceName, "task") : inputText ? taskIdFromQuery(inputText) : slugify(String(trace.id), "task"));
  const taskName =
    clampString(meta?.taskName, LIMITS.name) ??
    traceName ??
    inputText?.slice(0, LIMITS.name) ??
    taskId;

  const observations: Json[] = [
    ...(Array.isArray(trace.observations) ? (trace.observations.filter((o) => asRecord(o) !== null) as Json[]) : []),
    ...extraObservations,
  ];
  const rawScores: Json[] = [
    ...(Array.isArray(trace.scores) ? (trace.scores.filter((s) => asRecord(s) !== null) as Json[]) : []),
    ...extraScores,
  ];

  // Determine trace start timestamp in ms.
  let baseMs = parseMs(trace.timestamp);
  for (const obs of observations) {
    const s = parseMs(obs.startTime);
    if (s !== null && (baseMs === null || s < baseMs)) baseMs = s;
  }

  const events: RunEvent[] = [{ type: "run_start", t: 0, title: traceName ?? taskName }];
  let maxEndMs = 0;
  let totalTokens = 0;
  let hasTokens = false;
  let obsCostSum = 0;
  let hasObsCost = false;
  let hasError = false;

  // Sort observations by startTime when present.
  const sortedObs = [...observations].sort((a, b) => {
    const sa = parseMs(a.startTime) ?? 0;
    const sb = parseMs(b.startTime) ?? 0;
    return sa - sb;
  });

  for (let i = 0; i < sortedObs.length; i++) {
    const obs = sortedObs[i];
    const obsId = clampString(obs.id, LIMITS.id) ?? `obs-${i}`;
    const parentId = clampString(obs.parentObservationId, LIMITS.id);
    const obsType = typeof obs.type === "string" ? obs.type.toUpperCase() : "SPAN";
    const obsName = clampString(obs.name, LIMITS.title) ?? obsType.toLowerCase();
    const level = typeof obs.level === "string" ? obs.level.toUpperCase() : "DEFAULT";
    const ok = level !== "ERROR";
    if (!ok) hasError = true;

    const startAbs = parseMs(obs.startTime);
    const endAbs = parseMs(obs.endTime);
    const startMs = baseMs !== null && startAbs !== null ? Math.max(0, startAbs - baseMs) : 0;
    const endMs =
      baseMs !== null && endAbs !== null ? Math.max(startMs, endAbs - baseMs) : startMs;
    maxEndMs = Math.max(maxEndMs, endMs);

    const statusMsg = clampString(obs.statusMessage, LIMITS.error);
    const tokens = tokensFromObservation(obs);
    if (tokens !== undefined) {
      totalTokens += tokens;
      hasTokens = true;
    }
    const cost =
      typeof obs.calculatedTotalCost === "number"
        ? obs.calculatedTotalCost
        : typeof obs.totalCost === "number"
          ? obs.totalCost
          : undefined;
    if (cost !== undefined && Number.isFinite(cost) && cost >= 0) {
      obsCostSum += cost;
      hasObsCost = true;
    }

    const obsMeta = asRecord(obs.metadata);
    const explicitTool =
      clampString(obsMeta?.toolName, LIMITS.id) ??
      clampString(obsMeta?.tool, LIMITS.id) ??
      (obsType === "TOOL" || obsMeta?.kind === "tool" || obsName.startsWith("tool:") || obsName.startsWith("tool.")
        ? obsName.replace(/^tool[:.]/, "").slice(0, LIMITS.id)
        : undefined);

    if (obsType === "GENERATION") {
      const data: Record<string, string | number | boolean> = {};
      if (typeof obs.model === "string") data.model = obs.model;
      if (tokens !== undefined) data.tokens = tokens;
      events.push({
        id: obsId,
        parent: parentId,
        type: "model_call",
        t: startMs,
        title: obsName,
        ok,
        ...(ok ? {} : { error: statusMsg ?? "generation error", errorKind: inferErrorKind(statusMsg) }),
        ...(Object.keys(data).length ? { data } : {}),
      });
    } else if (explicitTool) {
      events.push({
        id: obsId,
        parent: parentId,
        type: "tool_call",
        t: startMs,
        title: obsName,
        tool: explicitTool,
        ...(obs.input !== undefined ? { args: obs.input } : {}),
      });
      events.push({
        parent: obsId,
        type: "tool_result",
        t: endMs,
        tool: explicitTool,
        ok,
        ...(ok ? {} : { error: statusMsg ?? `${explicitTool} failed`, errorKind: inferErrorKind(statusMsg) }),
      });
    } else if (obsType === "EVENT" && !ok) {
      events.push({
        id: obsId,
        parent: parentId,
        type: "error",
        t: startMs,
        title: obsName,
        ok: false,
        error: statusMsg ?? "event error",
        errorKind: inferErrorKind(statusMsg),
      });
    } else {
      events.push({
        id: obsId,
        parent: parentId,
        type: "state",
        t: startMs,
        title: obsName,
        ok,
        ...(ok ? {} : { error: statusMsg ?? "span error", errorKind: inferErrorKind(statusMsg) }),
      });
    }
  }

  const threshold = options.passThreshold ?? 1;
  const scores: Record<string, boolean> = {};
  const checks: RunCheck[] = [];

  for (let i = 0; i < rawScores.length; i++) {
    const sc = rawScores[i];
    const name = clampString(sc.name, LIMITS.id) ?? `score_${i + 1}`;
    const passed = scorePassed(sc.value ?? sc.stringValue, threshold);
    scores[name] = passed;
    events.push({
      type: "verification",
      t: maxEndMs,
      title: name,
      passed,
      ok: passed,
    });
  }

  const answer = textFromUnknown(trace.output, LIMITS.answer);

  if (options.scorer) {
    if (scores[options.scorer] === undefined) {
      scores[options.scorer] = !hasError && Boolean(answer);
    }
    checks.push({ type: "score_passed", scorer: options.scorer });
  } else if (Object.keys(scores).length > 0) {
    for (const scorer of Object.keys(scores)) {
      checks.push({ type: "score_passed", scorer });
    }
  } else {
    scores.trace_ok = !hasError && Boolean(answer);
    checks.push({ type: "score_passed", scorer: "trace_ok" });
  }

  // Langfuse trace.latency is in seconds.
  const durationMs =
    typeof trace.latency === "number" && Number.isFinite(trace.latency) && trace.latency >= 0
      ? trace.latency * 1000
      : maxEndMs > 0
        ? maxEndMs
        : undefined;

  const costUsd =
    typeof trace.totalCost === "number" && Number.isFinite(trace.totalCost) && trace.totalCost >= 0
      ? trace.totalCost
      : typeof trace.calculatedTotalCost === "number" &&
          Number.isFinite(trace.calculatedTotalCost) &&
          trace.calculatedTotalCost >= 0
        ? trace.calculatedTotalCost
        : hasObsCost
          ? obsCostSum
          : undefined;

  events.push({
    type: "run_end",
    t: durationMs ?? maxEndMs,
    ok: !hasError,
  });

  const outcome: RunOutcome = {};
  if (answer !== undefined) outcome.answer = answer;
  if (Object.keys(scores).length > 0) outcome.scores = scores;

  return {
    taskId,
    taskName,
    grader: "Imported from Langfuse trace export.",
    checks,
    startedAt: clampString(trace.timestamp, 64),
    costUsd,
    tokens: hasTokens ? Math.round(totalTokens) : undefined,
    durationMs,
    events,
    outcome,
  };
}

export function importLangfuseArm(
  raw: unknown,
  options: ArmImportOptions = {},
): ImportedArm | { error: string } {
  const extracted = extractLangfuse(raw);
  if ("error" in extracted) return extracted;

  const first = extracted.traces[0];
  const meta = asRecord(first.metadata);
  const harnessName = options.harnessName ?? harnessTagOf(first);
  const harnessId = options.harnessId ?? slugify(harnessName, "langfuse");

  const config: Record<string, unknown> = {};
  if (typeof first.release === "string") config.release = first.release;
  if (typeof first.version === "string") config.version = first.version;
  if (meta && typeof meta.model === "string") config.model = meta.model;
  if (meta && asRecord(meta.config)) Object.assign(config, meta.config);

  const runs = extracted.traces.map((trace) => {
    const id = String(trace.id);
    return convertLangfuseTrace(
      trace,
      extracted.observationsByTrace.get(id) ?? [],
      extracted.scoresByTrace.get(id) ?? [],
      options,
    );
  });

  return { harnessId, harnessName, config, runs };
}

export function importLangfuseTraces(
  inputs: unknown[],
  options: TraceImportOptions = {},
): TraceImportResult {
  if (inputs.length === 0) return { error: "No Langfuse trace inputs provided." };

  if (inputs.length === 1) {
    const extracted = extractLangfuse(inputs[0]);
    if ("error" in extracted) return extracted;
    const grouped = new Map<string, Json[]>();
    for (const trace of extracted.traces) {
      const tag = harnessTagOf(trace);
      const list = grouped.get(tag) ?? [];
      list.push(trace);
      grouped.set(tag, list);
    }
    const arms: ImportedArm[] = [];
    for (const [label, traces] of grouped.entries()) {
      const arm = importLangfuseArm(
        {
          traces,
          observations: traces.flatMap((t) => extracted.observationsByTrace.get(String(t.id)) ?? []),
          scores: traces.flatMap((t) => extracted.scoresByTrace.get(String(t.id)) ?? []),
        },
        {
          harnessName: label,
          scorer: options.scorer,
          passThreshold: options.passThreshold,
        },
      );
      if ("error" in arm) return arm;
      arms.push(arm);
    }
    return buildRunsFile(arms, options);
  }

  const arms: ImportedArm[] = [];
  for (let i = 0; i < inputs.length; i++) {
    const arm = importLangfuseArm(inputs[i], {
      harnessName: options.harnessNames?.[i],
      scorer: options.scorer,
      passThreshold: options.passThreshold,
    });
    if ("error" in arm) return arm;
    arms.push(arm);
  }
  return buildRunsFile(arms, options);
}
