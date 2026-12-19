import { stableHash } from "../hash.ts";
import { parseRunsFile, RUNS_KIND, runsFileSchema, type RunsFile } from "../ingest.ts";

export type TraceFormat = "causekeel" | "langfuse" | "otel";

export type RunEvent = RunsFile["runs"][number]["events"][number];
export type RunCheck = RunsFile["tasks"][number]["checks"][number];
export type RunOutcome = NonNullable<RunsFile["runs"][number]["outcome"]>;
export type ErrorKind = NonNullable<RunEvent["errorKind"]>;

export type NormalizedArmRun = {
  taskId: string;
  taskName: string;
  grader?: string;
  checks: RunCheck[];
  startedAt?: string;
  costUsd?: number;
  tokens?: number;
  durationMs?: number;
  events: RunEvent[];
  outcome: RunOutcome;
};

export type ImportedArm = {
  harnessId: string;
  harnessName: string;
  config?: Record<string, unknown>;
  runs: NormalizedArmRun[];
};

export type ArmImportOptions = {
  harnessId?: string;
  harnessName?: string;
  scorer?: string;
  passThreshold?: number;
};

export type TraceImportOptions = {
  format?: TraceFormat | "auto";
  name?: string;
  note?: string;
  track?: "general_agent" | "coding_agent";
  harnessNames?: string[];
  scorer?: string;
  passThreshold?: number;
};

export type TraceImportResult = { runs: RunsFile; dropped: string[] } | { error: string };

export const LIMITS = {
  id: 120,
  name: 200,
  title: 300,
  error: 2000,
  answer: 20000,
  citation: 500,
  citations: 100,
  events: 10000,
  checks: 20,
};

export function clampString(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, max);
}

export function slugify(value: string, fallback = "item", max = LIMITS.id): string {
  const cleaned = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, max);
  return cleaned || fallback;
}

export function taskIdFromQuery(query: string): string {
  const prefix = slugify(query.slice(0, 48), "task", 48);
  const hash = stableHash(query).slice(0, 8);
  return `${prefix}-${hash}`.slice(0, LIMITS.id);
}

export function scorePassed(value: unknown, threshold = 1): boolean {
  if (value === true) return true;
  if (value === false || value == null) return false;
  if (typeof value === "number") return Number.isFinite(value) && value >= threshold;
  if (typeof value === "string") {
    const norm = value.trim().toLowerCase();
    if (!norm) return false;
    if (norm === "pass" || norm === "passed" || norm === "true" || norm === "c" || norm === "yes") {
      return true;
    }
    if (norm === "fail" || norm === "failed" || norm === "false" || norm === "i" || norm === "no") {
      return false;
    }
    const num = Number(norm);
    if (Number.isFinite(num)) return num >= threshold;
  }
  return false;
}

export function inferErrorKind(message: string | undefined): ErrorKind | undefined {
  if (!message) return undefined;
  const text = message.toLowerCase();
  if (text.includes("timeout") || text.includes("timed out") || text.includes("deadline")) {
    return "timeout";
  }
  if (
    text.includes("unknown tool") ||
    text.includes("tool not found") ||
    text.includes("unregistered tool")
  ) {
    return "unknown_tool";
  }
  if (
    text.includes("invalid arg") ||
    text.includes("invalid param") ||
    text.includes("schema") ||
    text.includes("validation") ||
    text.includes("parse")
  ) {
    return "invalid_args";
  }
  if (text.includes("budget") || text.includes("token limit") || text.includes("rate limit")) {
    return "budget";
  }
  if (text.includes("max step") || text.includes("step limit") || text.includes("max turn")) {
    return "step_limit";
  }
  if (
    text.includes("unavailable") ||
    text.includes("503") ||
    text.includes("connection refused") ||
    text.includes("econnrefused")
  ) {
    return "unavailable";
  }
  return undefined;
}

export function sanitizeEvents(rawEvents: RunEvent[]): RunEvent[] {
  const limited = rawEvents.slice(0, LIMITS.events);
  const usedIds = new Set<string>();
  const idMap = new Map<string, string>();
  const out: RunEvent[] = [];

  for (const event of limited) {
    let nextId: string | undefined;
    if (event.id) {
      const base = event.id.slice(0, LIMITS.id);
      let candidate = base;
      let n = 2;
      while (usedIds.has(candidate)) {
        candidate = `${base.slice(0, LIMITS.id - 6)}-${n++}`;
      }
      usedIds.add(candidate);
      if (!idMap.has(event.id)) idMap.set(event.id, candidate);
      nextId = candidate;
    }
    const cleanData = event.data
      ? Object.fromEntries(
          Object.entries(event.data).filter(
            ([, v]) =>
              typeof v === "string" ||
              typeof v === "boolean" ||
              (typeof v === "number" && Number.isFinite(v)),
          ),
        )
      : undefined;

    out.push({
      ...event,
      ...(nextId ? { id: nextId } : { id: undefined }),
      ...(event.t !== undefined && Number.isFinite(event.t) && event.t >= 0
        ? { t: Math.round(event.t * 1000) / 1000 }
        : { t: undefined }),
      ...(event.title ? { title: event.title.slice(0, LIMITS.title) } : { title: undefined }),
      ...(event.tool ? { tool: event.tool.slice(0, LIMITS.id) } : { tool: undefined }),
      ...(event.error ? { error: event.error.slice(0, LIMITS.error) } : { error: undefined }),
      ...(cleanData && Object.keys(cleanData).length ? { data: cleanData } : { data: undefined }),
    });
  }

  const validIds = new Set(out.map((e) => e.id).filter((x): x is string => Boolean(x)));
  return out.map((event) => {
    const cleaned: RunEvent = { type: event.type };
    if (event.id) cleaned.id = event.id;
    if (event.parent) {
      const mapped = idMap.get(event.parent) ?? event.parent;
      if (validIds.has(mapped) && mapped !== event.id) cleaned.parent = mapped;
    }
    if (event.t !== undefined) cleaned.t = event.t;
    if (event.title) cleaned.title = event.title;
    if (event.tool) cleaned.tool = event.tool;
    if (event.args !== undefined) cleaned.args = event.args;
    if (event.ok !== undefined) cleaned.ok = event.ok;
    if (event.error) cleaned.error = event.error;
    if (event.errorKind) cleaned.errorKind = event.errorKind;
    if (event.passed !== undefined) cleaned.passed = event.passed;
    if (event.data) cleaned.data = event.data;
    return cleaned;
  });
}

function dedupeChecks(checks: RunCheck[]): RunCheck[] {
  const seen = new Set<string>();
  const out: RunCheck[] = [];
  for (const check of checks) {
    const key = JSON.stringify(check);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(check);
    }
    if (out.length >= LIMITS.checks) break;
  }
  return out;
}

export function validateRunsFile(raw: unknown): { ok: true; runs: RunsFile } | { ok: false; error: string } {
  const shape = runsFileSchema.safeParse(raw);
  if (!shape.success) {
    const first = shape.error.issues[0];
    const path = first?.path?.length ? `${first.path.join(".")}: ` : "";
    return { ok: false, error: `Schema validation failed: ${path}${first?.message ?? "invalid runs file"}` };
  }
  const checked = parseRunsFile(raw, undefined, { maxChars: Infinity });
  if ("error" in checked) {
    return { ok: false, error: `Cross-check validation failed: ${checked.error}` };
  }
  return { ok: true, runs: raw as RunsFile };
}

export function buildRunsFile(
  arms: ImportedArm[],
  options: TraceImportOptions = {},
): TraceImportResult {
  if (arms.length < 2) {
    return {
      error:
        "harnessbench-runs v1 requires at least two harnesses to compare. Provide --baseline and --candidate inputs (or a combined export containing at least two variants).",
    };
  }
  if (arms.length > 10) {
    return { error: `Too many harnesses (${arms.length}, max 10).` };
  }

  const dropped: string[] = [];
  const usedHarnessIds = new Set<string>();
  const normalizedArms = arms.map((arm, index) => {
    const displayName = (options.harnessNames?.[index] ?? arm.harnessName).trim().slice(0, LIMITS.id) || `Harness ${index + 1}`;
    const baseId = slugify(options.harnessNames?.[index] ? displayName : arm.harnessId || displayName, `harness-${index + 1}`);
    let id = baseId;
    let suffix = 2;
    while (usedHarnessIds.has(id)) {
      id = `${baseId.slice(0, LIMITS.id - 6)}-${suffix++}`;
    }
    usedHarnessIds.add(id);
    return {
      id,
      name: displayName,
      config: arm.config && Object.keys(arm.config).length > 0 ? arm.config : undefined,
      runs: arm.runs,
    };
  });

  // Group runs by taskId per arm.
  const byArmTask = normalizedArms.map((arm) => {
    const map = new Map<string, NormalizedArmRun[]>();
    for (const run of arm.runs) {
      const list = map.get(run.taskId) ?? [];
      list.push(run);
      map.set(run.taskId, list);
    }
    return map;
  });

  const allTaskIds = new Set<string>();
  for (const map of byArmTask) {
    for (const taskId of map.keys()) allTaskIds.add(taskId);
  }

  const commonTaskIds: string[] = [];
  for (const taskId of allTaskIds) {
    if (byArmTask.every((map) => (map.get(taskId)?.length ?? 0) > 0)) {
      commonTaskIds.push(taskId);
    } else {
      dropped.push(`task "${taskId}" is not present on all harnesses and was dropped.`);
    }
  }

  if (commonTaskIds.length === 0) {
    return { error: "No common tasks found across the provided harnesses." };
  }

  // Every (task, harness) pair must have the exact same trial count for parseRunsFile.
  const perTaskMin = commonTaskIds.map((taskId) =>
    Math.min(...byArmTask.map((map) => map.get(taskId)!.length)),
  );
  const commonTrials = Math.min(...perTaskMin);

  if (commonTrials < 1) {
    return { error: "No aligned trials found across harnesses." };
  }

  const tasks: RunsFile["tasks"] = [];
  const runs: RunsFile["runs"] = [];

  for (const taskId of commonTaskIds) {
    const sampleRuns = byArmTask.map((map) => map.get(taskId)![0]);
    const taskName = sampleRuns[0].taskName.slice(0, LIMITS.name) || taskId;
    const grader = sampleRuns.find((r) => r.grader)?.grader?.slice(0, 1000);
    const mergedChecks = dedupeChecks(sampleRuns.flatMap((r) => r.checks));
    const checks: RunCheck[] = mergedChecks.length
      ? mergedChecks
      : [{ type: "score_passed", scorer: options.scorer || "trace_ok" }];

    tasks.push({
      id: taskId.slice(0, LIMITS.id),
      name: taskName,
      ...(grader ? { grader } : {}),
      checks,
    });

    for (let armIndex = 0; armIndex < normalizedArms.length; armIndex++) {
      const arm = normalizedArms[armIndex];
      const armTaskRuns = byArmTask[armIndex].get(taskId)!;
      if (armTaskRuns.length > commonTrials) {
        dropped.push(
          `task "${taskId}" on harness "${arm.name}" had ${armTaskRuns.length} runs; trimmed to ${commonTrials} to match other pairs.`,
        );
      }
      for (let trial = 0; trial < commonTrials; trial++) {
        const run = armTaskRuns[trial];
        const outcome: RunOutcome = { ...run.outcome };
        if (outcome.answer !== undefined) {
          outcome.answer = outcome.answer.slice(0, LIMITS.answer);
        }
        if (outcome.citations !== undefined) {
          outcome.citations = outcome.citations
            .slice(0, LIMITS.citations)
            .map((c) => c.slice(0, LIMITS.citation));
        }
        // Ensure any score_passed check has a boolean entry in outcome.scores when missing.
        for (const check of checks) {
          if (check.type === "score_passed") {
            if (!outcome.scores) outcome.scores = {};
            if (outcome.scores[check.scorer] === undefined) {
              outcome.scores[check.scorer] = false;
            }
          }
        }

        const cleanRun: RunsFile["runs"][number] = {
          task: taskId.slice(0, LIMITS.id),
          harness: arm.id,
          trial,
          events: sanitizeEvents(run.events),
          outcome,
        };
        if (run.startedAt) cleanRun.startedAt = run.startedAt;
        if (run.costUsd !== undefined && Number.isFinite(run.costUsd) && run.costUsd >= 0) {
          cleanRun.costUsd = run.costUsd;
        }
        if (run.tokens !== undefined && Number.isFinite(run.tokens) && run.tokens >= 0) {
          cleanRun.tokens = Math.round(run.tokens);
        }
        if (run.durationMs !== undefined && Number.isFinite(run.durationMs) && run.durationMs >= 0) {
          cleanRun.durationMs = Math.round(run.durationMs * 1000) / 1000;
        }
        runs.push(cleanRun);
      }
    }
  }

  const harnesses: RunsFile["harnesses"] = normalizedArms.map((arm) => ({
    id: arm.id,
    name: arm.name,
    ...(arm.config ? { config: arm.config } : {}),
  }));

  const defaultName = `${harnesses.map((h) => h.name).join(" vs ")}`.slice(0, LIMITS.name);
  const runsFile: RunsFile = {
    kind: RUNS_KIND,
    version: 1,
    name: (options.name?.trim() || defaultName).slice(0, LIMITS.name),
    ...(options.note?.trim() ? { note: options.note.trim().slice(0, 2000) } : {}),
    createdAt: new Date().toISOString(),
    track: options.track ?? "general_agent",
    tasks,
    harnesses,
    runs,
  };

  const validated = validateRunsFile(runsFile);
  if (!validated.ok) {
    return { error: validated.error };
  }

  return { runs: validated.runs, dropped };
}
