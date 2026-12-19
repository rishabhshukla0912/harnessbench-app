/**
 * OpenTelemetry (OTLP/JSON) exported spans to HarnessBench runs v1.
 *
 * Accepts:
 * - Standard OTLP ExportTraceServiceRequest ({ resourceSpans: [...] })
 * - An array of ExportTraceServiceRequest objects
 * - { spans: [...] } or a flat array of OTel span objects with traceId and spanId
 *
 * Groups spans by traceId into individual runs and recognizes OTel GenAI semantic conventions
 * (gen_ai.*) as well as OpenInference attributes (llm.*, tool.*, openinference.span.kind).
 */

import {
  buildRunsFile,
  clampString,
  inferErrorKind,
  LIMITS,
  scorePassed,
  slugify,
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

type FlatSpan = {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  startNs: bigint;
  endNs: bigint;
  statusCode: "ok" | "error" | "unset";
  statusMessage?: string;
  attributes: Record<string, unknown>;
  resourceAttributes: Record<string, unknown>;
};

function asRecord(value: unknown): Json | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : null;
}

function decodeAnyValue(value: unknown): unknown {
  const rec = asRecord(value);
  if (!rec) return value;
  if ("stringValue" in rec) return rec.stringValue;
  if ("boolValue" in rec) return Boolean(rec.boolValue);
  if ("intValue" in rec) {
    const n = Number(rec.intValue);
    return Number.isFinite(n) ? n : rec.intValue;
  }
  if ("doubleValue" in rec) {
    const n = Number(rec.doubleValue);
    return Number.isFinite(n) ? n : rec.doubleValue;
  }
  if ("arrayValue" in rec) {
    const arr = asRecord(rec.arrayValue);
    return Array.isArray(arr?.values) ? arr.values.map(decodeAnyValue) : [];
  }
  if ("kvlistValue" in rec) {
    const kv = asRecord(rec.kvlistValue);
    return decodeAttributes(kv?.values);
  }
  return value;
}

function decodeAttributes(raw: unknown): Record<string, unknown> {
  if (Array.isArray(raw)) {
    const out: Record<string, unknown> = {};
    for (const item of raw) {
      const rec = asRecord(item);
      if (rec && typeof rec.key === "string") {
        out[rec.key] = decodeAnyValue(rec.value);
      }
    }
    return out;
  }
  const rec = asRecord(raw);
  if (rec) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rec)) {
      out[k] = decodeAnyValue(v);
    }
    return out;
  }
  return {};
}

function parseUnixNano(value: unknown): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isFinite(value)) return BigInt(Math.round(value));
  if (typeof value === "string" && /^\d+$/.test(value.trim())) return BigInt(value.trim());
  if (typeof value === "string") {
    const ms = Date.parse(value);
    if (!Number.isNaN(ms)) return BigInt(Math.round(ms)) * 1_000_000n;
  }
  return 0n;
}

function parseStatus(raw: unknown): { code: "ok" | "error" | "unset"; message?: string } {
  const rec = asRecord(raw);
  if (!rec) return { code: "unset" };
  const code = rec.code;
  const message = clampString(rec.message, LIMITS.error);
  if (code === 2 || code === "STATUS_CODE_ERROR" || code === "ERROR") {
    return { code: "error", message };
  }
  if (code === 1 || code === "STATUS_CODE_OK" || code === "OK") {
    return { code: "ok", message };
  }
  return { code: "unset", message };
}

function isOtelSpanObj(value: unknown): boolean {
  const rec = asRecord(value);
  return Boolean(rec && typeof rec.traceId === "string" && typeof rec.spanId === "string");
}

export function isOtelExport(raw: unknown): boolean {
  const rec = asRecord(raw);
  if (rec && Array.isArray(rec.resourceSpans)) return true;
  if (rec && Array.isArray(rec.spans) && rec.spans.length > 0 && isOtelSpanObj(rec.spans[0])) {
    return true;
  }
  if (Array.isArray(raw) && raw.length > 0) {
    const first = asRecord(raw[0]);
    if (first && Array.isArray(first.resourceSpans)) return true;
    return isOtelSpanObj(raw[0]);
  }
  return false;
}

function extractFlatSpans(raw: unknown): FlatSpan[] | { error: string } {
  const spans: FlatSpan[] = [];

  const pushSpan = (spanObj: Json, resourceAttributes: Record<string, unknown>) => {
    if (typeof spanObj.traceId !== "string" || !spanObj.traceId.trim()) return;
    if (typeof spanObj.spanId !== "string" || !spanObj.spanId.trim()) return;
    const status = parseStatus(spanObj.status);
    const startNs = parseUnixNano(spanObj.startTimeUnixNano ?? spanObj.startTime);
    const endNs = parseUnixNano(spanObj.endTimeUnixNano ?? spanObj.endTime);
    spans.push({
      traceId: spanObj.traceId.trim(),
      spanId: spanObj.spanId.trim(),
      parentSpanId:
        typeof spanObj.parentSpanId === "string" && spanObj.parentSpanId.trim()
          ? spanObj.parentSpanId.trim()
          : undefined,
      name: clampString(spanObj.name, LIMITS.title) ?? "span",
      startNs,
      endNs: endNs >= startNs ? endNs : startNs,
      statusCode: status.code,
      statusMessage: status.message,
      attributes: decodeAttributes(spanObj.attributes),
      resourceAttributes,
    });
  };

  const visitExport = (obj: Json) => {
    if (Array.isArray(obj.resourceSpans)) {
      for (const rsItem of obj.resourceSpans) {
        const rs = asRecord(rsItem);
        if (!rs) continue;
        const resource = asRecord(rs.resource);
        const resAttrs = decodeAttributes(resource?.attributes);
        const scopeSpans = Array.isArray(rs.scopeSpans)
          ? rs.scopeSpans
          : Array.isArray(rs.instrumentationLibrarySpans)
            ? rs.instrumentationLibrarySpans
            : [];
        for (const ssItem of scopeSpans) {
          const ss = asRecord(ssItem);
          if (!ss || !Array.isArray(ss.spans)) continue;
          for (const sp of ss.spans) {
            const spObj = asRecord(sp);
            if (spObj) pushSpan(spObj, resAttrs);
          }
        }
      }
    } else if (Array.isArray(obj.spans)) {
      const resAttrs = decodeAttributes(asRecord(obj.resource)?.attributes);
      for (const sp of obj.spans) {
        const spObj = asRecord(sp);
        if (spObj) pushSpan(spObj, resAttrs);
      }
    }
  };

  if (Array.isArray(raw)) {
    for (const item of raw) {
      const rec = asRecord(item);
      if (!rec) continue;
      if (Array.isArray(rec.resourceSpans) || Array.isArray(rec.spans)) {
        visitExport(rec);
      } else if (isOtelSpanObj(rec)) {
        pushSpan(rec, {});
      }
    }
  } else {
    const rec = asRecord(raw);
    if (!rec) return { error: "Input is not a valid OpenTelemetry OTLP JSON export." };
    visitExport(rec);
  }

  if (spans.length === 0) {
    return { error: "No valid OpenTelemetry spans found in input." };
  }
  return spans;
}

function numAttr(attrs: Record<string, unknown>, keys: string[]): number | undefined {
  for (const key of keys) {
    const v = attrs[key];
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (typeof v === "string" && v.trim() !== "") {
      const n = Number(v);
      if (Number.isFinite(n)) return n;
    }
  }
  return undefined;
}

function strAttr(attrs: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const v = attrs[key];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return undefined;
}

function harnessTagForSpans(traceSpans: FlatSpan[]): string {
  for (const span of traceSpans) {
    const fromAttr = strAttr(span.attributes, ["harness.id", "harnessbench.harness", "harness.name"]);
    if (fromAttr) return fromAttr.slice(0, LIMITS.id);
    const fromRes = strAttr(span.resourceAttributes, [
      "harness.id",
      "harnessbench.harness",
      "service.version",
      "service.name",
    ]);
    if (fromRes) return fromRes.slice(0, LIMITS.id);
  }
  return "otel";
}

function convertOtelTrace(traceId: string, traceSpans: FlatSpan[], options: ArmImportOptions = {}): NormalizedArmRun {
  const sorted = [...traceSpans].sort((a, b) => (a.startNs < b.startNs ? -1 : a.startNs > b.startNs ? 1 : 0));
  const minStartNs = sorted.reduce((min, s) => (s.startNs > 0n && (min === 0n || s.startNs < min) ? s.startNs : min), 0n);
  const maxEndNs = sorted.reduce((max, s) => (s.endNs > max ? s.endNs : max), minStartNs);

  const rootSpan = sorted.find((s) => !s.parentSpanId) ?? sorted[0];
  const mergedAttrs: Record<string, unknown> = {};
  for (const s of sorted) Object.assign(mergedAttrs, s.attributes);

  const explicitTaskId =
    strAttr(rootSpan.attributes, ["harnessbench.task.id", "eval.task.id", "task.id"]) ??
    strAttr(mergedAttrs, ["harnessbench.task.id", "eval.task.id", "task.id"]);
  const taskId = explicitTaskId ? explicitTaskId.slice(0, LIMITS.id) : slugify(rootSpan.name || traceId, "task");
  const taskName =
    strAttr(rootSpan.attributes, ["harnessbench.task.name", "eval.task.name", "task.name"]) ??
    rootSpan.name ??
    taskId;

  const events: RunEvent[] = [];
  const scores: Record<string, boolean> = {};
  const checks: RunCheck[] = [];
  const threshold = options.passThreshold ?? 1;

  let totalTokens = 0;
  let hasTokens = false;
  let totalCost = 0;
  let hasCost = false;
  let hasError = false;
  let answer: string | undefined;

  for (const span of sorted) {
    const startMs = minStartNs > 0n && span.startNs >= minStartNs ? Number(span.startNs - minStartNs) / 1_000_000 : 0;
    const endMs = minStartNs > 0n && span.endNs >= minStartNs ? Number(span.endNs - minStartNs) / 1_000_000 : startMs;
    const ok = span.statusCode !== "error";
    if (!ok) hasError = true;

    const attrs = span.attributes;
    const opName = strAttr(attrs, ["gen_ai.operation.name", "openinference.span.kind"])?.toLowerCase();
    const model = strAttr(attrs, ["gen_ai.request.model", "gen_ai.response.model", "llm.model_name"]);
    const toolName = strAttr(attrs, ["gen_ai.tool.name", "tool.name"]);
    const errText = !ok
      ? span.statusMessage ?? strAttr(attrs, ["error.message", "exception.message", "error.type"]) ?? "span error"
      : undefined;

    const inTokens = numAttr(attrs, ["gen_ai.usage.input_tokens", "gen_ai.usage.prompt_tokens", "llm.token_count.prompt"]);
    const outTokens = numAttr(attrs, [
      "gen_ai.usage.output_tokens",
      "gen_ai.usage.completion_tokens",
      "llm.token_count.completion",
    ]);
    const totTokens = numAttr(attrs, ["gen_ai.usage.total_tokens", "llm.token_count.total"]);
    if (totTokens !== undefined) {
      totalTokens += totTokens;
      hasTokens = true;
    } else if (inTokens !== undefined || outTokens !== undefined) {
      totalTokens += (inTokens ?? 0) + (outTokens ?? 0);
      hasTokens = true;
    }

    const cost = numAttr(attrs, ["gen_ai.usage.cost", "llm.cost.total", "cost.usd"]);
    if (cost !== undefined && cost >= 0) {
      totalCost += cost;
      hasCost = true;
    }

    const spanAnswer = strAttr(attrs, ["gen_ai.completion", "output.value", "harnessbench.answer"]);
    if (spanAnswer) answer = spanAnswer.slice(0, LIMITS.answer);

    // Extract evaluation/score attributes.
    if (attrs["eval.passed"] !== undefined) {
      scores.eval = scorePassed(attrs["eval.passed"], threshold);
    } else if (attrs["eval.score"] !== undefined) {
      scores.eval = scorePassed(attrs["eval.score"], threshold);
    }
    for (const [k, v] of Object.entries(attrs)) {
      const m = k.match(/^(?:harnessbench\.score|eval\.score|gen_ai\.evaluation)\.([a-zA-Z0-9_.-]+)$/);
      if (m) {
        const scorerName = m[1].slice(0, LIMITS.id);
        scores[scorerName] = scorePassed(v, threshold);
      }
    }

    const isTool = opName === "execute_tool" || opName === "tool" || Boolean(toolName);
    const isLlm =
      !isTool &&
      (opName === "chat" ||
        opName === "text_completion" ||
        opName === "generate_content" ||
        opName === "llm" ||
        Boolean(model));

    if (isTool) {
      const resolvedTool = (toolName ?? span.name).slice(0, LIMITS.id);
      const argsRaw = attrs["gen_ai.tool.call.arguments"] ?? attrs["tool.parameters"] ?? attrs["input.value"];
      events.push({
        id: span.spanId,
        parent: span.parentSpanId,
        type: "tool_call",
        t: startMs,
        title: span.name,
        tool: resolvedTool,
        ...(argsRaw !== undefined ? { args: argsRaw } : {}),
      });
      events.push({
        parent: span.spanId,
        type: "tool_result",
        t: endMs,
        tool: resolvedTool,
        ok,
        ...(errText ? { error: errText, errorKind: inferErrorKind(errText) } : {}),
      });
    } else if (isLlm) {
      const data: Record<string, string | number | boolean> = {};
      if (model) data.model = model;
      if (inTokens !== undefined) data.tokensIn = inTokens;
      if (outTokens !== undefined) data.tokensOut = outTokens;
      events.push({
        id: span.spanId,
        parent: span.parentSpanId,
        type: "model_call",
        t: startMs,
        title: span.name,
        ok,
        ...(errText ? { error: errText, errorKind: inferErrorKind(errText) } : {}),
        ...(Object.keys(data).length ? { data } : {}),
      });
    } else {
      events.push({
        id: span.spanId,
        parent: span.parentSpanId,
        type: span === rootSpan ? "run_start" : "state",
        t: startMs,
        title: span.name,
        ok,
        ...(errText ? { error: errText, errorKind: inferErrorKind(errText) } : {}),
      });
    }
  }

  const durationMs = maxEndNs > minStartNs ? Number(maxEndNs - minStartNs) / 1_000_000 : undefined;

  for (const [scorerName, passed] of Object.entries(scores)) {
    events.push({
      type: "verification",
      t: durationMs ?? 0,
      title: scorerName,
      passed,
      ok: passed,
    });
  }

  if (options.scorer) {
    if (scores[options.scorer] === undefined) {
      scores[options.scorer] = !hasError;
    }
    checks.push({ type: "score_passed", scorer: options.scorer });
  } else if (Object.keys(scores).length > 0) {
    for (const scorerName of Object.keys(scores)) {
      checks.push({ type: "score_passed", scorer: scorerName });
    }
  } else {
    scores.trace_ok = !hasError;
    checks.push({ type: "score_passed", scorer: "trace_ok" });
  }

  events.push({
    type: "run_end",
    t: durationMs ?? 0,
    ok: !hasError,
  });

  const startedAt =
    minStartNs > 0n ? new Date(Number(minStartNs / 1_000_000n)).toISOString() : undefined;

  const outcome: RunOutcome = {};
  if (answer !== undefined) outcome.answer = answer;
  if (Object.keys(scores).length > 0) outcome.scores = scores;

  return {
    taskId,
    taskName,
    grader: "Imported from OpenTelemetry OTLP JSON.",
    checks,
    startedAt,
    costUsd: hasCost ? totalCost : undefined,
    tokens: hasTokens ? Math.round(totalTokens) : undefined,
    durationMs,
    events,
    outcome,
  };
}

function groupByTraceId(spans: FlatSpan[]): Map<string, FlatSpan[]> {
  const byTrace = new Map<string, FlatSpan[]>();
  for (const span of spans) {
    const list = byTrace.get(span.traceId) ?? [];
    list.push(span);
    byTrace.set(span.traceId, list);
  }
  return byTrace;
}

export function importOtelArm(
  raw: unknown,
  options: ArmImportOptions = {},
): ImportedArm | { error: string } {
  const flatSpans = extractFlatSpans(raw);
  if ("error" in flatSpans) return flatSpans;

  const byTrace = groupByTraceId(flatSpans);
  const firstTraceSpans = byTrace.values().next().value as FlatSpan[];
  const harnessName = options.harnessName ?? harnessTagForSpans(firstTraceSpans);
  const harnessId = options.harnessId ?? slugify(harnessName, "otel");

  const config: Record<string, unknown> = { ...firstTraceSpans[0].resourceAttributes };
  const runs: NormalizedArmRun[] = [];
  for (const [traceId, traceSpans] of byTrace.entries()) {
    runs.push(convertOtelTrace(traceId, traceSpans, options));
  }

  return { harnessId, harnessName, config, runs };
}

export function importOtelTraces(
  inputs: unknown[],
  options: TraceImportOptions = {},
): TraceImportResult {
  if (inputs.length === 0) return { error: "No OpenTelemetry trace inputs provided." };

  if (inputs.length === 1) {
    const flatSpans = extractFlatSpans(inputs[0]);
    if ("error" in flatSpans) return flatSpans;
    const byTrace = groupByTraceId(flatSpans);
    const groupedByHarness = new Map<string, FlatSpan[]>();
    for (const traceSpans of byTrace.values()) {
      const tag = harnessTagForSpans(traceSpans);
      const list = groupedByHarness.get(tag) ?? [];
      list.push(...traceSpans);
      groupedByHarness.set(tag, list);
    }
    const arms: ImportedArm[] = [];
    for (const [label, groupSpans] of groupedByHarness.entries()) {
      const byGroupTrace = groupByTraceId(groupSpans);
      const runs: NormalizedArmRun[] = [];
      for (const [traceId, traceSpans] of byGroupTrace.entries()) {
        runs.push(convertOtelTrace(traceId, traceSpans, options));
      }
      arms.push({
        harnessId: slugify(label, "otel"),
        harnessName: label,
        config: { ...groupSpans[0].resourceAttributes },
        runs,
      });
    }
    return buildRunsFile(arms, options);
  }

  const arms: ImportedArm[] = [];
  for (let i = 0; i < inputs.length; i++) {
    const arm = importOtelArm(inputs[i], {
      harnessName: options.harnessNames?.[i],
      scorer: options.scorer,
      passThreshold: options.passThreshold,
    });
    if ("error" in arm) return arm;
    arms.push(arm);
  }
  return buildRunsFile(arms, options);
}
