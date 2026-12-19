/**
 * The full report for an imported experiment, outside the web app: the app's Markdown export
 * (verdict, metrics, tasks) plus adapter metrics, what changed between the configs, and the
 * failure causes with the trace events each one cites. Used by `npm run report`.
 */
import { adapterMetrics, type AdapterMetrics } from "./adapter-metrics.ts";
import { FAILURE_META } from "./catalog.ts";
import { configDiff, describeChanges, type DiffRow } from "./diff.ts";
import { experimentReport } from "./export.ts";
import { minOf } from "./extent.ts";
import {
  baselineComparisons,
  experimentInsight,
  summarize,
  type ColumnSummary,
  type PairedComparison,
} from "./metrics.ts";
import type { ExecutionRun, Experiment, FailureCategory } from "./types.ts";

export type TaskRows = "all" | "flipped" | "none";

export type ReportOptions = {
  /** Which rows the task table keeps. "flipped" keeps tasks where any harness differs from another. */
  tasks?: TaskRows;
  /** Most flipped tasks to list per comparison in the failure-cause section. */
  flips?: number;
};

export type CauseCount = {
  category: FailureCategory;
  label: string;
  summary: string;
  runs: number;
};

export type FlippedTask = {
  task: string;
  winner: string;
  loser: string;
  category: FailureCategory;
  summary: string;
  /** The events the diagnosis cited, from the losing run's trace. */
  evidence: { id: string; type: string; title: string }[];
};

export type FullReport = {
  kind: "harnessbench-report";
  version: 1;
  name: string;
  harnesses: { id: string; name: string }[];
  baseline: string;
  columns: Omit<ColumnSummary, "successCi">[];
  comparisons: PairedComparison[];
  adapterMetrics: (AdapterMetrics & { harness: string })[];
  configDiff: DiffRow[];
  changes: { harness: string; summary: string }[];
  failureCauses: { harness: string; failed: number; causes: CauseCount[] }[];
  flippedTasks: { candidate: string; total: number; tasks: FlippedTask[] }[];
  markdown: string;
};

export function fullReport(experiment: Experiment, options: ReportOptions = {}): FullReport {
  const taskRows = options.tasks ?? "flipped";
  const flipLimit = options.flips ?? 20;
  const harnesses = experiment.harnesses ?? [];
  const names = new Map(harnesses.map((harness) => [harness.versionId, harness.name]));
  const fileId = (versionId: string) => versionId.slice(experiment.id.length + 1);
  const name = (versionId: string) => names.get(versionId) ?? fileId(versionId);
  const tasks = experiment.tasks ?? [];
  const columns = experiment.versionIds.map((id) => summarize(experiment.runs, id, name(id)));
  const comparisons = baselineComparisons(experiment);

  const byKey = new Map<string, ExecutionRun[]>();
  for (const run of experiment.runs) {
    const key = `${run.harnessVersionId}|${run.taskId}`;
    byKey.set(key, [...(byKey.get(key) ?? []), run]);
  }
  const passRate = (versionId: string, task: string) => {
    const runs = byKey.get(`${versionId}|${task}`) ?? [];
    return runs.length ? runs.filter((run) => run.evaluation.passed).length / runs.length : 0;
  };
  const flipped = (task: string) =>
    new Set(experiment.versionIds.map((id) => passRate(id, task))).size > 1;
  const tableTasks =
    taskRows === "all"
      ? tasks
      : taskRows === "flipped"
        ? tasks.filter((task) => flipped(task.id))
        : [];

  const exported = experimentReport({
    experiment,
    suiteName: "imported",
    insight: experimentInsight(experiment, names),
    columns,
    tasks: tableTasks.map((task) => ({ id: task.id, name: task.name })),
  });

  const report = tableTasks.length
    ? taskRows === "flipped"
      ? exported.replace(
          "## Tasks\n\n",
          `## Tasks\n\nTasks where the harnesses differ: ${tableTasks.length} of ${tasks.length}.\n\n`,
        )
      : exported
    : exported.replace(/## Tasks\n\n\| Task[^\n]*\n\| ---[^\n]*\n\n/, "");

  const metrics = experiment.versionIds.map((id) => ({
    harness: name(id),
    ...adapterMetrics(experiment.runs, id),
  }));
  const diff = configDiff(harnesses);
  const baseConfig = harnesses[0]?.config ?? {};
  const changes = harnesses.slice(1).map((harness) => ({
    harness: harness.name,
    summary: describeChanges(baseConfig, harness.config ?? {}) || "No config change.",
  }));

  const failureCauses = experiment.versionIds.map((id) => {
    const failed = experiment.runs.filter(
      (run) => run.harnessVersionId === id && !run.evaluation.passed,
    );
    const counts = new Map<string, CauseCount>();
    for (const run of failed) {
      const diagnosis = run.diagnosis;
      if (!diagnosis) continue;
      const key = `${diagnosis.category}|${diagnosis.summary}`;
      const entry = counts.get(key) ?? {
        category: diagnosis.category,
        label: FAILURE_META[diagnosis.category]?.label ?? diagnosis.category,
        summary: diagnosis.summary,
        runs: 0,
      };
      entry.runs += 1;
      counts.set(key, entry);
    }
    return {
      harness: name(id),
      failed: failed.length,
      causes: [...counts.values()].sort((a, b) => b.runs - a.runs),
    };
  });

  const base = experiment.versionIds[0];
  const flippedTasks = experiment.versionIds.slice(1).map((candidate) => {
    const rows: FlippedTask[] = [];
    for (const task of tasks) {
      const a = passRate(base, task.id);
      const b = passRate(candidate, task.id);
      if (a === b) continue;
      const loserId = a > b ? candidate : base;
      const losing = (byKey.get(`${loserId}|${task.id}`) ?? []).find(
        (run) => !run.evaluation.passed && run.diagnosis,
      );
      if (!losing?.diagnosis) continue;
      rows.push({
        task: task.id,
        winner: name(a > b ? base : candidate),
        loser: name(loserId),
        category: losing.diagnosis.category,
        summary: losing.diagnosis.summary,
        evidence: losing.diagnosis.evidenceIds.flatMap((evidenceId) => {
          const event = losing.events.find((item) => item.id === evidenceId);
          return event ? [{ id: event.id, type: event.type, title: event.title }] : [];
        }),
      });
    }
    return { candidate: name(candidate), total: rows.length, tasks: rows.slice(0, flipLimit) };
  });

  const markdown = [
    report.trimEnd(),
    "",
    adapterMarkdown(metrics),
    configMarkdown(
      harnesses.map((harness) => harness.name),
      diff,
      changes,
    ),
    causesMarkdown(failureCauses, flippedTasks, name(base)),
  ].join("\n");

  return {
    kind: "harnessbench-report",
    version: 1,
    name: experiment.name,
    harnesses: experiment.versionIds.map((id) => ({ id: fileId(id), name: name(id) })),
    baseline: fileId(base),
    columns: columns.map(({ successCi: _successCi, ...column }) => column),
    comparisons,
    adapterMetrics: metrics,
    configDiff: diff,
    changes,
    failureCauses,
    flippedTasks,
    markdown,
  };
}

const pct = (value: number | null) => (value == null ? "n/a" : `${(value * 100).toFixed(1)}%`);
const cell = (value: string) => value.replaceAll("|", "/").replaceAll("\n", " ");
const row = (cells: string[]) => `| ${cells.map(cell).join(" | ")} |`;
const rule = (n: number) => `| ${Array.from({ length: n }, () => "---").join(" | ")} |`;

function adapterMarkdown(metrics: (AdapterMetrics & { harness: string })[]): string {
  const k = minOf(metrics.map((m) => m.k));
  const lines: [string, (m: AdapterMetrics) => string][] = [
    ["pass@1", (m) => pct(m.passAt1)],
    [
      k >= 2 ? `pass@${k}` : "pass@k",
      (m) => (k >= 2 && m.passAtK != null ? pct(m.passAtK) : "needs 2+ attempts per task"),
    ],
    [
      "Recovery rate",
      (m) =>
        m.recovery.rate == null
          ? "no tool errors"
          : `${pct(m.recovery.rate)} (${m.recovery.recovered}/${m.recovery.opportunities})`,
    ],
    [
      "Tool-call accuracy",
      (m) =>
        m.toolAccuracy.rate == null
          ? "no tool calls"
          : `${pct(m.toolAccuracy.rate)} (${m.toolAccuracy.accurate}/${m.toolAccuracy.calls})`,
    ],
    [
      "Passing runs per 1k tokens",
      (m) =>
        m.efficiency.perThousandTokens == null
          ? "tokens not reported"
          : m.efficiency.perThousandTokens.toFixed(2),
    ],
    [
      "Hallucination rate",
      (m) =>
        m.hallucination.rate == null
          ? "n/a"
          : `${pct(m.hallucination.rate)} (${m.hallucination.hallucinated}/${m.hallucination.runs}; ${m.hallucination.judged} judged)`,
    ],
  ];
  return [
    "## Adapter metrics",
    "",
    "Descriptive, from the traces. Not tested for significance. A hallucination rate with no judged runs counts only unknown-tool calls, so it is a lower bound.",
    "",
    row(["Metric", ...metrics.map((m) => m.harness)]),
    rule(metrics.length + 1),
    ...lines.map(([label, read]) => row([label, ...metrics.map(read)])),
    "",
  ].join("\n");
}

function configMarkdown(
  names: string[],
  diff: DiffRow[],
  changes: { harness: string; summary: string }[],
): string {
  if (!diff.length)
    return [
      "## What changed",
      "",
      "The harness configs are identical, or the file gives none.",
      "",
    ].join("\n");
  return [
    "## What changed",
    "",
    ...changes.map((change) => `- **${change.harness}** vs ${names[0]}: ${change.summary}`),
    "",
    "A setting some harness does not set reads as *not set*: unknown, not a change. Those rows come last.",
    "",
    row(["Setting", ...names]),
    rule(names.length + 1),
    ...diff.map((item) => row([item.path, ...item.values])),
    "",
  ].join("\n");
}

function causesMarkdown(
  failureCauses: FullReport["failureCauses"],
  flippedTasks: FullReport["flippedTasks"],
  baseline: string,
): string {
  const lines = [
    "## Failure causes",
    "",
    "Each failed run's cause, as the diagnosis rules named it. Each cause cites trace events; insufficient evidence means no rule matched.",
    "",
  ];
  for (const harness of failureCauses) {
    lines.push(
      `### ${harness.harness}: ${harness.failed} failed run${harness.failed === 1 ? "" : "s"}`,
      "",
    );
    if (!harness.causes.length) {
      lines.push("No failures.", "");
      continue;
    }
    lines.push(row(["Category", "Cause", "Runs"]), rule(3));
    for (const cause of harness.causes)
      lines.push(row([cause.label, cause.summary, String(cause.runs)]));
    lines.push("");
  }
  for (const comparison of flippedTasks) {
    lines.push(`### Tasks that flip: ${comparison.candidate} vs ${baseline}`, "");
    if (!comparison.total) {
      lines.push("No task flips.", "");
      continue;
    }
    const shown =
      comparison.tasks.length < comparison.total
        ? ` Showing ${comparison.tasks.length} of ${comparison.total}.`
        : "";
    lines.push(`The cause on the losing side, with the events it cites.${shown}`, "");
    lines.push(row(["Task", "Won", "Lost", "Cause", "Evidence"]), rule(5));
    for (const task of comparison.tasks) {
      const evidence =
        task.evidence.map((event) => `${event.type}: ${event.title}`.slice(0, 120)).join("; ") ||
        "—";
      lines.push(row([task.task, task.winner, task.loser, task.summary, evidence]));
    }
    lines.push("");
  }
  return lines.join("\n");
}
