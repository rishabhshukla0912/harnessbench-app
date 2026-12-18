import { GRADER_VERSION } from "./catalog.ts";
import { parseRunsFile, RUNS_KIND } from "./ingest.ts";
import type { BenchTask, Experiment, HarnessConfig, LabRun } from "./types.ts";
import { adapterMetrics } from "./adapter-metrics.ts";
import { baselineComparisons, evidenceSentence, seconds, type ColumnSummary } from "./metrics.ts";
import { formatP } from "./stats.ts";

export type WorkspaceBundle = {
  kind: "harnessbench-workspace";
  version: 1;
  exportedAt: string;
  grader: string;
  configs: HarnessConfig[];
  customTasks: BenchTask[];
  experiments: Experiment[];
  labRuns: LabRun[];
};

export function workspaceBundle(input: {
  configs: HarnessConfig[];
  customTasks: BenchTask[];
  experiments: Experiment[];
  labRuns: LabRun[];
}): WorkspaceBundle {
  return {
    kind: "harnessbench-workspace",
    version: 1,
    exportedAt: new Date().toISOString(),
    grader: GRADER_VERSION,
    configs: input.configs,
    customTasks: input.customTasks,
    experiments: input.experiments,
    labRuns: input.labRuns,
  };
}

export function experimentBundle(input: {
  experiment: Experiment;
  suiteName: string;
  insight: string;
  columns: ColumnSummary[];
  tasks: { id: string; name: string }[];
}): Record<string, unknown> {
  return {
    kind: "harnessbench-experiment",
    version: 1,
    exportedAt: new Date().toISOString(),
    grader: GRADER_VERSION,
    suiteName: input.suiteName,
    insight: input.insight,
    experiment: input.experiment,
    summary: input.columns.map((column) => ({
      versionId: column.versionId,
      name: column.name,
      attempts: column.attempts,
      successes: column.successes,
      successRate: column.successRate,
      successLow: column.successLow,
      successHigh: column.successHigh,
      successCi95: [column.successCiLow, column.successCiHigh],
      successCiMethod: column.successCi
        ? { method: `task-level bootstrap, ${column.successCi.method}`, seed: column.successCi.seed, resamples: column.successCi.resamples, tasks: column.successCi.tasks }
        : null,
      avgCost: column.avgCost,
      avgCostLow: column.avgCostLow,
      avgCostHigh: column.avgCostHigh,
      medianMs: column.medianMs,
      medianLow: column.medianLow,
      medianHigh: column.medianHigh,
      costPerSuccess: column.costPerSuccess,
      costReported: column.costReported,
      latencyReported: column.latencyReported,
      failures: column.failures,
    })),
    comparisons: baselineComparisons(input.experiment),
    adapterMetrics:
      input.experiment.source === "imported"
        ? input.experiment.versionIds.map((id) => adapterMetrics(input.experiment.runs, id))
        : null,
    tasks: input.tasks,
  };
}

export function experimentReport(input: {
  experiment: Experiment;
  suiteName: string;
  insight: string;
  columns: ColumnSummary[];
  tasks: { id: string; name: string }[];
}): string {
  const imported = input.experiment.source === "imported";
  const head = ["Metric", ...input.columns.map((column) => cell(column.name))].join(" | ");
  const rule = ["---", ...input.columns.map(() => "---")].join(" | ");
  const metric = (label: string, read: (column: ColumnSummary) => string) =>
    [cell(label), ...input.columns.map((column) => cell(read(column)))].join(" | ");
  const rows = [
    metric("Task success", (column) => rateCell(column)),
    metric("Cost per success", (column) => (column.costReported ? money(column.costPerSuccess) : NOT_REPORTED)),
    metric("Cost per attempt", (column) =>
      column.costReported ? rangeMoney(column.avgCost, column.avgCostLow, column.avgCostHigh) : NOT_REPORTED,
    ),
    metric("Median latency", (column) =>
      column.latencyReported ? rangeSeconds(column.medianMs, column.medianLow, column.medianHigh) : NOT_REPORTED,
    ),
  ];
  const taskHead = ["Task", ...input.columns.map((column) => cell(column.name))].join(" | ");
  // One pass over the runs, not one per task and column: a big file has 10,000 tasks.
  const tally = new Map<string, { passed: number; total: number }>();
  for (const run of input.experiment.runs) {
    const key = `${run.taskId}\u0000${run.harnessVersionId}`;
    const entry = tally.get(key) ?? { passed: 0, total: 0 };
    entry.total += 1;
    if (run.evaluation.passed) entry.passed += 1;
    tally.set(key, entry);
  }
  const taskRows = input.tasks.map((task) => {
    const cells = input.columns.map((column) => {
      const entry = tally.get(`${task.id}\u0000${column.versionId}`);
      return entry ? `${entry.passed}/${entry.total}` : "—";
    });
    return [cell(task.name), ...cells].join(" | ");
  });
  return [
    `# ${input.experiment.name}`,
    "",
    input.experiment.note || "Same tasks. Different harness versions.",
    "",
    ...(imported
      ? ["Source: imported runs", `Repeats: ${input.experiment.repeats ?? 1}`]
      : [
          `Suite: ${input.suiteName}`,
          `Seed: ${input.experiment.seed}`,
          `Repeats: ${input.experiment.repeats ?? 1}`,
          `Injection: ${input.experiment.injection}`,
        ]),
    `Grader: ${GRADER_VERSION}`,
    "",
    ...(imported ? [] : ["> **Simulated.** No model ran. A rule engine wrote these traces. Do not quote these numbers.", ""]),
    "## Reading",
    "",
    input.insight,
    "",
    "## Is the difference real?",
    "",
    "Only tasks where the harnesses disagree count as evidence. Paired test: exact McNemar with one attempt per task, sign-flip permutation test on per-task pass-rate differences with repeats. With more than one candidate, p is Holm-adjusted. Pass-rate intervals are 95% task-level bootstrap intervals (seeded, 2000 resamples), so repeats of a task are never counted as new tasks. The verdict covers these tasks only.",
    "",
    "| Comparison | Tasks that differ | Split | p | Reading |",
    "| --- | --- | --- | --- | --- |",
    ...baselineComparisons(input.experiment).map((comparison) => {
      const name = (id: string) => input.columns.find((column) => column.versionId === id)?.name ?? id;
      const base = name(comparison.baselineId);
      const cand = name(comparison.candidateId);
      const differ = comparison.candidateBetter + comparison.baselineBetter;
      return `| ${cell(`${cand} vs ${base}`)} | ${differ} of ${comparison.tasks} | ${comparison.candidateBetter}–${comparison.baselineBetter} | ${formatP(comparison.pAdjusted).replace("p ", "")}${comparison.adjustment === "holm" ? " (Holm)" : ""} | ${cell(evidenceSentence(comparison, base, cand))} |`;
    }),
    "",
    "## Metrics",
    "",
    `| ${head} |`,
    `| ${rule} |`,
    ...rows.map((row) => `| ${row} |`),
    "",
    "## Tasks",
    "",
    `| ${taskHead} |`,
    `| ${["---", ...input.columns.map(() => "---")].join(" | ")} |`,
    ...taskRows.map((row) => `| ${row} |`),
    "",
    imported
      ? "These runs were recorded outside HarnessBench and imported. The checklist graded the reported outcomes and the traces. Diagnoses cite trace events."
      : "This record did not call a live model. The adapter wrote traces. A separate checklist graded them. The first repeat is stable. Later repeats move only when temperature is above zero.",
    "",
  ].join("\n");
}

const NOT_REPORTED = "not reported";

function rateCell(column: ColumnSummary): string {
  const point = `${Math.round(column.successRate * 100)}% (${column.successes}/${column.attempts}; 95% task bootstrap ${Math.round(column.successCiLow * 100)}–${Math.round(column.successCiHigh * 100)}%)`;
  const low = Math.round(column.successLow * 100);
  const high = Math.round(column.successHigh * 100);
  if (low === high) return point;
  return `${point}, range ${low}–${high}%`;
}

function money(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return `$${value.toFixed(2)}`;
}

function rangeMoney(point: number, low: number, high: number): string {
  const mid = money(point);
  if (money(low) === money(high)) return mid;
  return `${mid}, range ${money(low)}–${money(high)}`;
}

function rangeSeconds(point: number, low: number, high: number): string {
  const mid = seconds(point);
  if (seconds(low) === seconds(high)) return mid;
  return `${mid}, range ${seconds(low)}–${seconds(high)}`;
}

function cell(value: string): string {
  return value.replaceAll("|", "/");
}

export function downloadFile(filename: string, mime: string, body: string): void {
  const blob = new Blob([body], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function fileSlug(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48);
  return slug || "export";
}

export type ImportedBundle = {
  configs: HarnessConfig[];
  customTasks: BenchTask[];
  experiments: Experiment[];
  labRuns: LabRun[];
  label: string;
};

export function readBundle(raw: unknown): ImportedBundle | { error: string } {
  if (!raw || typeof raw !== "object") return { error: "That file is not a HarnessBench export." };
  const record = raw as Record<string, unknown>;
  if (record.kind === "harnessbench-workspace") {
    const configs = asConfigs(record.configs);
    const experiments = asExperiments(record.experiments);
    if (!configs.length && !experiments.length) return { error: "The workspace file has no harnesses or experiments." };
    return {
      configs,
      customTasks: asTasks(record.customTasks),
      experiments,
      labRuns: asLabRuns(record.labRuns),
      label: `Imported ${experiments.length} experiments and ${configs.length} harnesses.`,
    };
  }
  if (record.kind === RUNS_KIND) {
    const parsed = parseRunsFile(raw);
    if ("error" in parsed) return parsed;
    const { experiment } = parsed;
    return {
      configs: [],
      customTasks: [],
      experiments: [experiment],
      labRuns: [],
      label: `Imported ${experiment.runs.length} runs of ${experiment.tasks?.length ?? 0} tasks on ${experiment.versionIds.length} harnesses. Re-importing the same file replaces it.`,
    };
  }
  if (record.kind === "harnessbench-experiment") {
    const experiments = asExperiments(record.experiment ? [record.experiment] : []);
    if (!experiments.length) return { error: "The experiment file has no run record." };
    return {
      configs: [],
      customTasks: asTasks(record.customTasks),
      experiments,
      labRuns: [],
      label: `Imported ${experiments[0]?.name ?? "experiment"}.`,
    };
  }
  return { error: "That file is not a HarnessBench export or runs file." };
}

function asConfigs(value: unknown): HarnessConfig[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isConfig).slice(0, 40);
}

function asTasks(value: unknown): BenchTask[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isTask).slice(0, 80);
}

function asExperiments(value: unknown): Experiment[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isExperiment).slice(0, 40).map((experiment) => ({
    ...experiment,
    name: experiment.name || "Imported experiment",
    note: experiment.note ?? "",
    seed: Number.isFinite(experiment.seed) ? experiment.seed : 1,
    repeats: experiment.repeats ?? 1,
    injection: experiment.injection ?? "none",
    createdAt: experiment.createdAt || new Date().toISOString(),
    status: "complete" as const,
  }));
}

function asLabRuns(value: unknown): LabRun[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isLab).slice(0, 12);
}

function isConfig(value: unknown): value is HarnessConfig {
  if (!value || typeof value !== "object") return false;
  const config = value as HarnessConfig;
  return typeof config.id === "string" && (config.adapter === "general_agent" || config.adapter === "coding_agent") && Array.isArray(config.versions);
}

function isTask(value: unknown): value is BenchTask {
  if (!value || typeof value !== "object") return false;
  const task = value as BenchTask;
  return typeof task.id === "string" && typeof task.name === "string" && Array.isArray(task.checks) && task.checks.length > 0;
}

function isExperiment(value: unknown): value is Experiment {
  if (!value || typeof value !== "object") return false;
  const experiment = value as Experiment;
  return typeof experiment.id === "string" && typeof experiment.suiteId === "string" && Array.isArray(experiment.versionIds) && Array.isArray(experiment.runs);
}

function isLab(value: unknown): value is LabRun {
  if (!value || typeof value !== "object") return false;
  const lab = value as LabRun;
  return typeof lab.id === "string" && lab.run != null && typeof lab.run === "object";
}
