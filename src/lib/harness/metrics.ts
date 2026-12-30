import { FAILURE_META } from "./catalog.ts";
import { describeChanges } from "./diff.ts";
import { maxOf, minOf } from "./extent.ts";
import { formatP, taskBootstrap } from "./stats.ts";
import { verdict, type Comparison as VerdictComparison, type Interval } from "../verdict/index.ts";
import type { ExecutionRun, Experiment, FailureCategory, ImportedHarness } from "./types.ts";

export type ColumnSummary = {
  versionId: string;
  name: string;
  attempts: number;
  successes: number;
  successRate: number;
  totalCost: number;
  avgCost: number;
  costPerSuccess: number | null;
  /** False when any run left cost out. Cost figures then cover only some runs: show them as not reported. */
  costReported: boolean;
  /** False when any run had no clock. Latency figures then mean nothing: show them as not reported. */
  latencyReported: boolean;
  medianMs: number;
  p95Ms: number;
  avgRetries: number;
  loopRate: number;
  policyRate: number;
  failures: Partial<Record<FailureCategory, number>>;
  successLow: number;
  successHigh: number;
  /**
   * 95% task-level bootstrap interval on the mean per-task pass rate (seeded,
   * 2000 resamples). Repeats of a task are resampled together, never as new tasks.
   */
  successCiLow: number;
  successCiHigh: number;
  successCi: Interval | null;
  medianLow: number;
  medianHigh: number;
  avgCostLow: number;
  avgCostHigh: number;
};

export function summarize(runs: ExecutionRun[], versionId: string, name: string): ColumnSummary {
  const mine = runs.filter((run) => run.harnessVersionId === versionId);
  const successes = mine.filter((run) => run.evaluation.passed);
  const latencies = mine.map((run) => run.durationMs).sort((a, b) => a - b);
  const totalCost = mine.reduce((sum, run) => sum + run.costUsd, 0);
  const failures: Partial<Record<FailureCategory, number>> = {};
  for (const run of mine) {
    if (!run.diagnosis) continue;
    failures[run.diagnosis.category] = (failures[run.diagnosis.category] ?? 0) + 1;
  }
  const groups = new Map<number, ExecutionRun[]>();
  for (const run of mine) {
    const trial = run.trial ?? 0;
    const group = groups.get(trial) ?? [];
    group.push(run);
    groups.set(trial, group);
  }
  const rates: number[] = [];
  const medians: number[] = [];
  const costs: number[] = [];
  for (const group of groups.values()) {
    rates.push(group.length ? group.filter((run) => run.evaluation.passed).length / group.length : 0);
    const latenciesInTrial = group.map((run) => run.durationMs).sort((a, b) => a - b);
    medians.push(quantile(latenciesInTrial, 0.5));
    const cost = group.reduce((sum, run) => sum + run.costUsd, 0);
    costs.push(group.length ? cost / group.length : 0);
  }
  const byTask = new Map<string, { n: number; c: number }>();
  for (const run of mine) {
    const task = byTask.get(run.taskId) ?? { n: 0, c: 0 };
    task.n += 1;
    if (run.evaluation.passed) task.c += 1;
    byTask.set(run.taskId, task);
  }
  const ci = taskBootstrap([...byTask.values()].map((task) => task.c / task.n));
  return {
    versionId,
    name,
    attempts: mine.length,
    successes: successes.length,
    successRate: mine.length ? successes.length / mine.length : 0,
    totalCost,
    avgCost: mine.length ? totalCost / mine.length : 0,
    costPerSuccess: successes.length ? totalCost / successes.length : null,
    costReported: mine.every((run) => run.costReported !== false),
    latencyReported: mine.every((run) => run.timed !== false),
    medianMs: quantile(latencies, 0.5),
    p95Ms: quantile(latencies, 0.95),
    avgRetries: mine.length ? mine.reduce((sum, run) => sum + run.retries, 0) / mine.length : 0,
    loopRate: mine.length ? mine.filter((run) => run.loop).length / mine.length : 0,
    policyRate: mine.length ? mine.filter((run) => run.policyViolated).length / mine.length : 0,
    failures,
    successCiLow: ci?.low ?? 0,
    successCiHigh: ci?.high ?? 1,
    successCi: ci,
    successLow: minOf(rates),
    successHigh: maxOf(rates),
    medianLow: minOf(medians),
    medianHigh: maxOf(medians),
    avgCostLow: minOf(costs),
    avgCostHigh: maxOf(costs),
  };
}

function quantile(sorted: number[], q: number): number {
  if (!sorted.length) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * q) - 1));
  return sorted[index];
}

export type PairedComparison = {
  baselineId: string;
  candidateId: string;
  /** Tasks with attempts on both harnesses. */
  tasks: number;
  /** Tasks where the candidate's pass rate is higher. */
  candidateBetter: number;
  /** Tasks where the baseline's pass rate is higher. */
  baselineBetter: number;
  same: number;
  p: number;
  /** Holm-adjusted p when more than one candidate is compared with the baseline, otherwise equal to `p`. */
  pAdjusted: number;
  adjustment: "holm" | "none";
  leader: "baseline" | "candidate" | null;
  /** Decided on `pAdjusted`. */
  significant: boolean;
  /** More disagreeing tasks, split the same way, before p < 0.05. Null when there is no leader or no realistic number. */
  moreNeeded: number | null;
  /** Exact McNemar with one attempt per task. A sign-flip permutation test on per-task pass-rate differences with repeats. */
  method: "mcnemar" | "permutation";
  /** Candidate minus baseline mean per-task pass rate, paired task-level bootstrap. */
  difference: Interval | null;
};

function fromVerdict(c: VerdictComparison, adjustment: "holm" | "none"): PairedComparison {
  return {
    baselineId: c.baseline,
    candidateId: c.candidate,
    tasks: c.tasks,
    candidateBetter: c.candidateBetter,
    baselineBetter: c.baselineBetter,
    same: c.same,
    p: c.p,
    pAdjusted: c.pAdjusted,
    adjustment,
    leader: c.leader,
    significant: c.significant,
    moreNeeded: c.moreNeeded,
    method: c.method,
    difference: c.difference,
  };
}

function comparisonsFor(runs: ExecutionRun[], baselineId: string, candidateIds: string[]): PairedComparison[] {
  const wanted = new Set([baselineId, ...candidateIds]);
  const results = runs
    .filter((run) => wanted.has(run.harnessVersionId))
    .map((run) => ({ task: run.taskId, harness: run.harnessVersionId, passed: run.evaluation.passed }));
  const present = new Set(results.map((result) => result.harness));
  const empty = (candidateId: string): PairedComparison => ({
    baselineId,
    candidateId,
    tasks: 0,
    candidateBetter: 0,
    baselineBetter: 0,
    same: 0,
    p: 1,
    pAdjusted: 1,
    adjustment: "none",
    leader: null,
    significant: false,
    moreNeeded: null,
    method: "mcnemar",
    difference: null,
  });
  const usable = candidateIds.filter((id) => present.has(id));
  if (!present.has(baselineId) || !usable.length) return candidateIds.map(empty);
  const v = verdict({ results, baseline: baselineId, harnesses: [baselineId, ...usable] });
  const byId = new Map(v.comparisons.map((c) => [c.candidate, fromVerdict(c, v.multiplicity.method)]));
  return candidateIds.map((id) => byId.get(id) ?? empty(id));
}

/**
 * Paired comparison of two harnesses on the tasks they share, from the shared verdict engine.
 * Repeats of one task are averaged into that task's pass rate, never pooled as new tasks.
 */
export function pairedComparison(runs: ExecutionRun[], baselineId: string, candidateId: string): PairedComparison {
  return comparisonsFor(runs, baselineId, [candidateId])[0];
}

/**
 * The first harness is the baseline. Every other harness is compared with it.
 * With more than one candidate, p-values are Holm-adjusted and `significant` uses the adjusted value.
 */
export function baselineComparisons(experiment: Experiment): PairedComparison[] {
  const [baseline, ...others] = experiment.versionIds;
  if (!baseline) return [];
  return comparisonsFor(experiment.runs, baseline, others);
}

/** One sentence on whether a task-success difference could be chance. Never states a winner without it. */
export function evidenceSentence(comparison: PairedComparison, baselineName: string, candidateName: string): string {
  const { candidateBetter, baselineBetter, p } = comparison;
  const differ = candidateBetter + baselineBetter;
  if (!comparison.tasks) return "They share no tasks, so they cannot be compared.";
  if (differ === 0) {
    return `They passed and failed the same tasks, so these ${comparison.tasks} tasks give no evidence either way on task success.`;
  }
  const leaderName = comparison.leader === "candidate" ? candidateName : comparison.leader === "baseline" ? baselineName : null;
  const lead = Math.max(candidateBetter, baselineBetter);
  const trail = Math.min(candidateBetter, baselineBetter);
  const otherName = leaderName === candidateName ? baselineName : candidateName;
  const split = `${differ} task${differ === 1 ? "" : "s"} differ`;
  if (!leaderName) {
    return `${split}, split evenly (${formatP(p)}). Neither harness leads on task success.`;
  }
  const favor = trail === 0 ? `${lead === 1 ? "it favors" : lead === 2 ? "both favor" : "all favor"} ${leaderName}` : `${lead} favor ${leaderName}, ${trail} favor ${otherName}`;
  const pText = comparison.adjustment === "holm" ? `${formatP(p)}, Holm-adjusted ${formatP(comparison.pAdjusted).replace("p ", "")}` : formatP(p);
  if (comparison.significant) {
    return `${split}: ${favor} (${pText}). That is unlikely to be chance.`;
  }
  const more =
    comparison.moreNeeded == null
      ? " At this split, no realistic number of extra tasks would settle it."
      : ` About ${comparison.moreNeeded} more task${comparison.moreNeeded === 1 ? "" : "s"} that differ, split the same way, would make it hold${comparison.adjustment === "holm" ? " before the Holm adjustment" : ""}.`;
  return `${split}: ${favor} (${pText}). That could be chance.${more}`;
}

/** Harness configs for an experiment: the imported ones, or the spec each simulated run snapshotted. */
export function experimentHarnesses(experiment: Experiment, names: Map<string, string>): ImportedHarness[] {
  if (experiment.harnesses?.length) return experiment.harnesses;
  return experiment.versionIds.map((versionId) => {
    const run = experiment.runs.find((item) => item.harnessVersionId === versionId && item.specSnapshot);
    return {
      versionId,
      name: harnessName(experiment, names, versionId),
      hash: run?.versionHash ?? null,
      config: (run?.specSnapshot as unknown as Record<string, unknown> | undefined) ?? null,
    };
  });
}

/** "Changed from A to B: retries 0 → 2." Empty when configs are missing. */
export function changeSentence(harnesses: ImportedHarness[], from: number, to: number, names: [string, string]): string {
  const a = harnesses[from];
  const b = harnesses[to];
  if (!a?.config || !b?.config) return "";
  const text = describeChanges(a.config, b.config);
  return text ? `Changed from ${names[0]} to ${names[1]}: ${text}.` : `${names[0]} and ${names[1]} record identical configs.`;
}

/** Display name for a harness: the caller's map, then the runs file, then the id. */
export function harnessName(experiment: Experiment, names: Map<string, string>, versionId: string): string {
  return names.get(versionId) ?? experiment.harnesses?.find((item) => item.versionId === versionId)?.name ?? versionId;
}

export function experimentInsight(experiment: Experiment, names: Map<string, string>): string {
  const columns = experiment.versionIds.map((id) => summarize(experiment.runs, id, harnessName(experiment, names, id)));
  if (columns.length < 2 || !experiment.runs.length) return "Run the suite to compare harnesses on the same tasks.";
  const harnesses = experimentHarnesses(experiment, names);
  const [base, ...others] = columns;
  const comparisons = baselineComparisons(experiment);

  if (others.length > 1) {
    const lines = others.map((column, index) => {
      const comparison = comparisons[index];
      return `${column.name} passed ${column.successes}/${column.attempts}. ${evidenceSentence(comparison, base.name, column.name)}`;
    });
    const anyHolds = comparisons.some((comparison) => comparison.significant);
    return `Each harness is compared with ${base.name}, which passed ${base.successes}/${base.attempts}. ${lines.join(" ")}${anyHolds ? "" : " No ranking until a comparison holds after the Holm adjustment."}${spreadSentence(experiment, columns)}`;
  }

  const other = others[0];
  const comparison = comparisons[0];
  const change = changeSentence(harnesses, 0, 1, [base.name, other.name]);
  const head = `${other.name} passed ${other.successes}/${other.attempts} attempts and ${base.name} ${base.successes}/${base.attempts}.`;
  const evidence = evidenceSentence(comparison, base.name, other.name);

  const cheaper = other.avgCost <= base.avgCost ? other : base;
  const pricier = cheaper === other ? base : other;
  const costLine =
    base.totalCost + other.totalCost === 0 || !base.costReported || !other.costReported
      ? ""
      : other.costPerSuccess != null && base.costPerSuccess != null
      ? ` Cost per success: ${usd(other.costPerSuccess)} for ${other.name}, ${usd(base.costPerSuccess)} for ${base.name}.`
      : cheaper.avgCost < pricier.avgCost
        ? ` ${cheaper.name} spends less per attempt (${usd(cheaper.avgCost)} vs ${usd(pricier.avgCost)}).`
        : "";
  const leader = comparison.leader === "candidate" ? other : comparison.leader === "baseline" ? base : null;
  const trailer = leader === other ? base : other;
  const cleared =
    leader && trailer
      ? Object.entries(trailer.failures)
          .filter(([category, count]) => count && !leader.failures[category as FailureCategory])
          .map(([category, count]) => `${FAILURE_META[category as FailureCategory].label.toLowerCase()} (${count})`)
      : [];
  const clearedLine = leader && cleared.length ? ` Failures seen only on ${trailer.name}: ${cleared.join(", ")}.` : "";
  const latencyLine =
    !base.latencyReported || !other.latencyReported
      ? ""
      : other.medianMs > base.medianMs * 1.25
      ? ` Median time rises from ${seconds(base.medianMs)} to ${seconds(other.medianMs)}.`
      : other.medianMs * 1.25 < base.medianMs
        ? ` Median time drops from ${seconds(base.medianMs)} to ${seconds(other.medianMs)}.`
        : "";
  return `${head} ${evidence}${change ? ` ${change}` : ""}${costLine}${latencyLine}${clearedLine}${spreadSentence(experiment, columns)}`;
}

export function pct(value: number): string {
  return `${Math.round(value * 100)}%`;
}

export function spreadText(low: number, high: number, format: (value: number) => string = pct): string | null {
  const left = format(low);
  const right = format(high);
  if (left === right) return null;
  return `${left}–${right}`;
}

function spreadSentence(experiment: Experiment, columns: ColumnSummary[]): string {
  if ((experiment.repeats ?? 1) <= 1) return "";
  const moving = columns.filter((column) => spreadText(column.successLow, column.successHigh));
  if (moving.length) {
    const parts = columns.map((column) => {
      const band = spreadText(column.successLow, column.successHigh);
      return band ? `${column.name} ${band}` : `${column.name} stayed at ${pct(column.successRate)}`;
    });
    return ` Across repeats, ${parts.join("; ")}.`;
  }
  if (columns.some((column) => spreadText(column.medianLow, column.medianHigh, seconds))) {
    // Says how repeats varied within each harness, not whether the harnesses differ: the old
    // "Pass or fail held still" read as "no difference" next to a comparison that found one.
    return " Each harness's pass rate was the same on every repeat; only latency varied between repeats.";
  }
  return "";
}

export function usd(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return `$${value.toFixed(2)}`;
}

export function seconds(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
}

export function formatWhen(iso: string): string {
  const date = new Date(iso);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${date.getUTCDate()} ${months[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

export function tokens(value: number): string {
  if (value >= 1000) return `${(value / 1000).toFixed(1)}k`;
  return String(value);
}
