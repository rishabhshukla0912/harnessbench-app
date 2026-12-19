/**
 * CauseKeel trace document v1 (docs/trace-schema.v1.json) to HarnessBench runs v1.
 *
 * Accepts a single CauseKeel trace document, an array of trace documents, or { traces: [...] }.
 * When given one input containing traces with multiple configName values, traces are grouped
 * into harnesses automatically. When given two or more inputs (e.g. baseline and candidate files),
 * each input becomes one harness arm.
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

const CAUSEKEEL_SPAN_TYPES = new Set([
  "workflow",
  "retrieval",
  "rerank",
  "context",
  "llm",
  "eval",
  "tool",
]);

function asRecord(value: unknown): Json | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : null;
}

function isSingleCauseKeelDoc(value: unknown): boolean {
  const doc = asRecord(value);
  if (!doc) return false;
  if (typeof doc.query !== "string" || !doc.query.trim()) return false;
  if (!Array.isArray(doc.spans)) return false;
  if (doc.schemaVersion !== undefined && doc.schemaVersion !== 1) return false;
  if (doc.spans.length === 0) return doc.schemaVersion === 1 || typeof doc.configName === "string";
  const firstSpan = asRecord(doc.spans[0]);
  return Boolean(firstSpan && typeof firstSpan.type === "string" && CAUSEKEEL_SPAN_TYPES.has(firstSpan.type));
}

export function isCauseKeelTrace(raw: unknown): boolean {
  if (isSingleCauseKeelDoc(raw)) return true;
  if (Array.isArray(raw) && raw.length > 0) return isSingleCauseKeelDoc(raw[0]);
  const rec = asRecord(raw);
  if (rec && Array.isArray(rec.traces) && rec.traces.length > 0) {
    return isSingleCauseKeelDoc(rec.traces[0]);
  }
  return false;
}

function extractDocs(raw: unknown): Json[] | { error: string } {
  if (isSingleCauseKeelDoc(raw)) return [raw as Json];
  if (Array.isArray(raw)) {
    if (raw.length === 0) return { error: "CauseKeel input array is empty." };
    const docs: Json[] = [];
    for (let i = 0; i < raw.length; i++) {
      if (!isSingleCauseKeelDoc(raw[i])) {
        return { error: `CauseKeel trace[${i}] is missing required fields (query and spans).` };
      }
      docs.push(raw[i] as Json);
    }
    return docs;
  }
  const rec = asRecord(raw);
  if (rec && Array.isArray(rec.traces)) {
    return extractDocs(rec.traces);
  }
  return { error: "Input is not a valid CauseKeel trace document v1." };
}

function evaluateNumeric(answer: string | undefined, expected: Json): boolean {
  if (!answer || typeof expected.value !== "number") return false;
  const tolerance = typeof expected.tolerance === "number" && expected.tolerance >= 0 ? expected.tolerance : 0;
  const matches = answer.replace(/,/g, "").match(/-?\d+(?:\.\d+)?/g);
  if (!matches) return false;
  return matches.some((m) => {
    const n = Number(m);
    return Number.isFinite(n) && Math.abs(n - (expected.value as number)) <= tolerance;
  });
}

function extractConfig(doc: Json): Record<string, unknown> {
  const keys = [
    "model",
    "configName",
    "filter",
    "topK",
    "retrieveK",
    "reranker",
    "groundednessGuard",
    "contextTokenBudget",
    "latencyBudgetMs",
    "maxSteps",
    "maxDepth",
  ];
  const config: Record<string, unknown> = {};
  for (const key of keys) {
    if (doc[key] !== undefined) config[key] = doc[key];
  }
  return config;
}

function convertCauseKeelDoc(doc: Json, options: ArmImportOptions = {}): NormalizedArmRun {
  const query = String(doc.query);
  const title = clampString(doc.title, LIMITS.name);
  const explicitTaskId = clampString(doc.taskId, LIMITS.id);
  const taskId = explicitTaskId ?? (title ? slugify(title, "task") : taskIdFromQuery(query));
  const taskName = title ?? query.slice(0, LIMITS.name);
  const answer = clampString(doc.answer, LIMITS.answer);
  const threshold = options.passThreshold ?? 1;

  const events: RunEvent[] = [];
  const citations = new Set<string>();
  const scores: Record<string, boolean> = {};
  const checks: RunCheck[] = [];

  let maxEndMs = 0;
  let totalTokens = 0;
  let hasTokens = false;
  let spanCostSum = 0;
  let hasSpanCost = false;
  let hasErrorSpan = false;

  const spans = Array.isArray(doc.spans) ? doc.spans : [];

  for (let i = 0; i < spans.length; i++) {
    const span = asRecord(spans[i]);
    if (!span || typeof span.type !== "string") continue;

    const spanId = clampString(span.id, LIMITS.id) ?? `span-${i}`;
    const parentId = typeof span.parentId === "string" && span.parentId.trim() ? span.parentId.trim().slice(0, LIMITS.id) : undefined;
    const startMs = typeof span.startMs === "number" && Number.isFinite(span.startMs) && span.startMs >= 0 ? span.startMs : 0;
    const durationMs = typeof span.durationMs === "number" && Number.isFinite(span.durationMs) && span.durationMs >= 0 ? span.durationMs : 0;
    const endMs = startMs + durationMs;
    maxEndMs = Math.max(maxEndMs, endMs);

    const status = typeof span.status === "string" ? span.status : "ok";
    const ok = status !== "error";
    if (!ok) hasErrorSpan = true;

    const note = clampString(span.note, LIMITS.error);
    const spanName = clampString(span.name, LIMITS.title);

    if (typeof span.tokensIn === "number" && Number.isFinite(span.tokensIn)) {
      totalTokens += span.tokensIn;
      hasTokens = true;
    }
    if (typeof span.tokensOut === "number" && Number.isFinite(span.tokensOut)) {
      totalTokens += span.tokensOut;
      hasTokens = true;
    }
    if (
      typeof span.tokensIn !== "number" &&
      typeof span.tokensOut !== "number" &&
      typeof span.tokensUsed === "number" &&
      Number.isFinite(span.tokensUsed)
    ) {
      totalTokens += span.tokensUsed;
      hasTokens = true;
    }
    if (typeof span.costUsd === "number" && Number.isFinite(span.costUsd) && span.costUsd >= 0) {
      spanCostSum += span.costUsd;
      hasSpanCost = true;
    }

    if (Array.isArray(span.chunks)) {
      for (const rawChunk of span.chunks) {
        const chunk = asRecord(rawChunk);
        if (chunk && typeof chunk.docId === "string" && chunk.inContext !== false) {
          citations.add(chunk.docId);
        }
      }
    }

    switch (span.type) {
      case "workflow": {
        events.push({
          id: spanId,
          parent: parentId,
          type: i === 0 ? "run_start" : "state",
          t: startMs,
          title: spanName ?? "workflow",
          ok,
          ...(ok ? {} : { error: note ?? "workflow error", errorKind: inferErrorKind(note) }),
        });
        break;
      }
      case "llm": {
        const data: Record<string, string | number | boolean> = {};
        if (typeof span.model === "string") data.model = span.model;
        if (typeof span.tokensIn === "number") data.tokensIn = span.tokensIn;
        if (typeof span.tokensOut === "number") data.tokensOut = span.tokensOut;
        if (typeof span.guarded === "boolean") data.guarded = span.guarded;
        events.push({
          id: spanId,
          parent: parentId,
          type: "model_call",
          t: startMs,
          title: spanName ?? (typeof span.model === "string" ? span.model : "llm"),
          ok,
          ...(ok ? {} : { error: note ?? "llm error", errorKind: inferErrorKind(note) }),
          ...(Object.keys(data).length ? { data } : {}),
        });
        break;
      }
      case "tool":
      case "retrieval": {
        const toolName =
          clampString(span.toolName, LIMITS.id) ??
          clampString(span.name, LIMITS.id) ??
          span.type;
        let parsedArgs: unknown = span.args;
        if (typeof span.args === "string") {
          try {
            parsedArgs = JSON.parse(span.args);
          } catch {
            parsedArgs = span.args;
          }
        }
        events.push({
          id: spanId,
          parent: parentId,
          type: "tool_call",
          t: startMs,
          title: spanName ?? toolName,
          tool: toolName,
          ...(parsedArgs !== undefined ? { args: parsedArgs } : {}),
        });
        const errText = !ok ? note ?? clampString(span.result, LIMITS.error) ?? `${toolName} failed` : undefined;
        events.push({
          parent: spanId,
          type: "tool_result",
          t: endMs,
          tool: toolName,
          ok,
          ...(errText ? { error: errText, errorKind: inferErrorKind(errText) } : {}),
        });
        break;
      }
      case "rerank":
      case "context": {
        const data: Record<string, string | number | boolean> = { stage: span.type };
        if (typeof span.tokensUsed === "number") data.tokensUsed = span.tokensUsed;
        if (typeof span.tokenBudget === "number") data.tokenBudget = span.tokenBudget;
        if (typeof span.topK === "number") data.topK = span.topK;
        events.push({
          id: spanId,
          parent: parentId,
          type: "state",
          t: startMs,
          title: spanName ?? span.type,
          ok,
          ...(ok ? {} : { error: note ?? `${span.type} error`, errorKind: inferErrorKind(note) }),
          data,
        });
        break;
      }
      case "eval": {
        const ev = asRecord(span.evaluation);
        const evalName = clampString(ev?.name, LIMITS.id) ?? slugify(spanName ?? "eval", "eval");
        const passed =
          typeof ev?.passed === "boolean"
            ? ev.passed
            : ev?.score !== undefined
              ? scorePassed(ev.score, threshold)
              : ok;
        scores[evalName] = passed;
        events.push({
          id: spanId,
          parent: parentId,
          type: "verification",
          t: endMs,
          title: evalName,
          passed,
          ok: passed,
          ...(ev?.explanation ? { data: { explanation: String(ev.explanation).slice(0, 300) } } : {}),
        });
        break;
      }
    }
  }

  // Top-level evaluations array.
  if (Array.isArray(doc.evaluations)) {
    for (let i = 0; i < doc.evaluations.length; i++) {
      const ev = asRecord(doc.evaluations[i]);
      if (!ev) continue;
      const evalName = clampString(ev.name, LIMITS.id) ?? `eval_${i + 1}`;
      const passed =
        typeof ev.passed === "boolean"
          ? ev.passed
          : ev.score !== undefined
            ? scorePassed(ev.score, threshold)
            : ev.label !== undefined
              ? scorePassed(ev.label, threshold)
              : false;
      scores[evalName] = passed;
      events.push({
        type: "verification",
        t: maxEndMs,
        title: evalName,
        passed,
        ok: passed,
      });
    }
  }

  // Expected assertion mapping.
  const expected = asRecord(doc.expected);
  if (expected && typeof expected.kind === "string") {
    if (expected.kind === "contains" && typeof expected.text === "string" && expected.text.trim()) {
      checks.push({ type: "answer_includes", text: expected.text.slice(0, 500) });
    } else if (expected.kind === "regex" && typeof expected.pattern === "string") {
      let matched = false;
      try {
        const re = new RegExp(expected.pattern, typeof expected.flags === "string" ? expected.flags : "");
        matched = Boolean(answer && re.test(answer));
      } catch {
        matched = false;
      }
      scores.expected_regex = matched;
      checks.push({ type: "score_passed", scorer: "expected_regex" });
    } else if (expected.kind === "numeric") {
      scores.expected_numeric = evaluateNumeric(answer, expected);
      checks.push({ type: "score_passed", scorer: "expected_numeric" });
    }
  }

  // If a specific scorer is requested, prefer it; otherwise include all collected evaluation scores.
  if (options.scorer) {
    if (scores[options.scorer] === undefined) {
      scores[options.scorer] = !hasErrorSpan && Boolean(answer);
    }
    checks.push({ type: "score_passed", scorer: options.scorer });
  } else {
    for (const scorerName of Object.keys(scores)) {
      checks.push({ type: "score_passed", scorer: scorerName });
    }
  }

  if (checks.length === 0) {
    const fallbackScorer = "trace_ok";
    scores[fallbackScorer] = !hasErrorSpan && Boolean(answer);
    checks.push({ type: "score_passed", scorer: fallbackScorer });
  }

  events.push({
    type: "run_end",
    t: maxEndMs,
    ok: !hasErrorSpan,
  });

  const outcome: RunOutcome = {};
  if (answer !== undefined) outcome.answer = answer;
  if (citations.size > 0) outcome.citations = Array.from(citations);
  if (Object.keys(scores).length > 0) outcome.scores = scores;

  const costUsd =
    typeof doc.costUsd === "number" && Number.isFinite(doc.costUsd) && doc.costUsd >= 0
      ? doc.costUsd
      : hasSpanCost
        ? spanCostSum
        : undefined;

  return {
    taskId,
    taskName,
    grader: "Imported from CauseKeel trace v1.",
    checks,
    startedAt: clampString(doc.startedAt, 64),
    costUsd,
    tokens: hasTokens ? Math.round(totalTokens) : undefined,
    durationMs: maxEndMs > 0 ? maxEndMs : undefined,
    events,
    outcome,
  };
}

export function importCauseKeelArm(
  raw: unknown,
  options: ArmImportOptions = {},
): ImportedArm | { error: string } {
  const docs = extractDocs(raw);
  if ("error" in docs) return docs;

  const firstConfigName = docs.map((d) => clampString(d.configName, LIMITS.id)).find(Boolean);
  const firstModel = docs.map((d) => clampString(d.model, LIMITS.id)).find(Boolean);
  const harnessName = options.harnessName ?? firstConfigName ?? firstModel ?? "causekeel";
  const harnessId = options.harnessId ?? slugify(harnessName, "causekeel");
  const config = extractConfig(docs[0]);

  const runs = docs.map((doc) => convertCauseKeelDoc(doc, options));
  return { harnessId, harnessName, config, runs };
}

export function importCauseKeelTraces(
  inputs: unknown[],
  options: TraceImportOptions = {},
): TraceImportResult {
  if (inputs.length === 0) return { error: "No CauseKeel trace inputs provided." };

  // Single input may contain multiple configName variants; split them into arms automatically.
  if (inputs.length === 1) {
    const docs = extractDocs(inputs[0]);
    if ("error" in docs) return docs;
    const grouped = new Map<string, Json[]>();
    for (const doc of docs) {
      const key = clampString(doc.configName, LIMITS.id) ?? clampString(doc.model, LIMITS.id) ?? "default";
      const list = grouped.get(key) ?? [];
      list.push(doc);
      grouped.set(key, list);
    }
    const arms: ImportedArm[] = [];
    for (const [label, groupDocs] of grouped.entries()) {
      const arm = importCauseKeelArm(groupDocs, {
        harnessName: label,
        scorer: options.scorer,
        passThreshold: options.passThreshold,
      });
      if ("error" in arm) return arm;
      arms.push(arm);
    }
    return buildRunsFile(arms, options);
  }

  const arms: ImportedArm[] = [];
  for (let i = 0; i < inputs.length; i++) {
    const arm = importCauseKeelArm(inputs[i], {
      harnessName: options.harnessNames?.[i],
      scorer: options.scorer,
      passThreshold: options.passThreshold,
    });
    if ("error" in arm) return arm;
    arms.push(arm);
  }
  return buildRunsFile(arms, options);
}
