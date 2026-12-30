import { useEffect, useMemo } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { CompareCharts } from "@/components/compare-chart";
import { AppShell } from "@/components/shell";
import { PageHeader, Panel, Pill, Button } from "@/components/bits";
import { FAILURE_META, INJECTION_META } from "@/lib/harness/catalog";
import { experimentTasks, suiteById, versionNames } from "@/lib/harness/data";
import { downloadFile, experimentBundle, experimentReport, fileSlug } from "@/lib/harness/export";
import { configDiff, NOT_SET } from "@/lib/harness/diff";
import { cn } from "@/lib/cn";
import {
  baselineComparisons,
  evidenceSentence,
  experimentInsight,
  harnessName,
  pct,
  seconds,
  spreadText,
  summarize,
  tokens,
  usd,
  type PairedComparison,
} from "@/lib/harness/metrics";
import { formatP } from "@/lib/harness/stats";
import { adapterMetrics } from "@/lib/harness/adapter-metrics";
import { minOf } from "@/lib/harness/extent";
import { useBench } from "@/lib/harness/store";
import type { ExecutionRun, FailureCategory, ImportedHarness } from "@/lib/harness/types";

export const Route = createFileRoute("/experiments/$experimentId")({
  component: ExperimentPage,
});

const ROWS: { key: string; label: string; hint?: string; read: (column: ReturnType<typeof summarize>) => string }[] = [
  {
    key: "success",
    label: "Task success",
    hint: "95% task-level bootstrap interval in brackets: tasks are resampled, repeats stay with their task. With few tasks it is wide.",
    read: (column) =>
      withSpread(
        `${pct(column.successRate)} · ${column.successes}/${column.attempts} [${pct(column.successCiLow)}–${pct(column.successCiHigh)}]`,
        spreadText(column.successLow, column.successHigh),
      ),
  },
  {
    key: "cps",
    label: "Cost per success",
    read: (column) => (column.costReported ? usd(column.costPerSuccess) : "not reported"),
  },
  {
    key: "avg",
    label: "Cost per attempt",
    read: (column) =>
      column.costReported
        ? withSpread(usd(column.avgCost), spreadText(column.avgCostLow, column.avgCostHigh, usd))
        : "not reported",
  },
  {
    key: "p50",
    label: "Median latency",
    read: (column) =>
      column.latencyReported
        ? withSpread(seconds(column.medianMs), spreadText(column.medianLow, column.medianHigh, seconds))
        : "not reported",
  },
  { key: "p95", label: "p95 latency", read: (column) => (column.latencyReported ? seconds(column.p95Ms) : "not reported") },
  { key: "retry", label: "Retries per attempt", read: (column) => column.avgRetries.toFixed(2) },
  { key: "loop", label: "Loop rate", read: (column) => pct(column.loopRate) },
  {
    key: "policy",
    label: "Policy violations",
    hint: "A passed task can still violate sandbox, network, or budget rules. Spend over the cost cap is flagged here after the run. It does not stop the run.",
    read: (column) => pct(column.policyRate),
  },
];

function ExperimentPage() {
  const { experimentId } = Route.useParams();
  const experiment = useBench((state) => state.experiments.find((item) => item.id === experimentId));
  const configs = useBench((state) => state.configs);
  const customTasks = useBench((state) => state.customTasks);
  const finishRunning = useBench((state) => state.finishRunning);

  useEffect(() => {
    if (experiment?.status !== "running") return;
    const timer = window.setTimeout(() => finishRunning(experiment.id), 420);
    return () => window.clearTimeout(timer);
  }, [experiment?.id, experiment?.status, finishRunning]);

  const names = useMemo(() => versionNames(configs, experiment ? [experiment] : []), [configs, experiment]);

  if (!experiment) {
    return (
      <AppShell>
        <PageHeader kicker="Experiment" title="Not in this workspace" />
      </AppShell>
    );
  }

  const imported = experiment.source === "imported";
  const suite = suiteById(experiment.suiteId, customTasks);
  const suiteName = imported ? "Imported runs" : (suite?.name ?? experiment.suiteId);
  // Tasks whose pass rate differs from the baseline's: the only tasks the paired test counts.
  // They go first in the matrix and are marked, so the evidence is not buried among ties.
  const differs = differingTasks(experiment.runs, experiment.versionIds);
  const allTasks = experimentTasks(experiment, customTasks);
  // Exports keep the suite order; only the on-screen matrix is reordered.
  const tasks = [...allTasks.filter((task) => differs.has(task.id)), ...allTasks.filter((task) => !differs.has(task.id))];
  // An imported file can leave cost out. Then every cost reads $0, which says nothing.
  const costless = imported && experiment.runs.every((run) => run.costUsd === 0);
  const rows = ROWS.filter((row) => !(imported && row.key === "policy") && !(costless && (row.key === "cps" || row.key === "avg")));
  const columns = experiment.versionIds.map((id) => summarize(experiment.runs, id, harnessName(experiment, names, id)));
  const categories = failureCategories(columns);

  return (
    <AppShell>
      <PageHeader
        kicker="Experiment"
        title={experiment.name}
        lede={
          experiment.note ||
          (imported ? "Runs recorded outside HarnessBench. Same tasks, different harnesses." : "Same tasks. Different harness versions.")
        }
      />
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Pill tone={experiment.status === "complete" ? "pass" : "brass"}>{experiment.status}</Pill>
        {imported ? (
          <Pill tone="brass">Imported runs</Pill>
        ) : (
          <>
            <Pill tone="fail">Simulated</Pill>
            <Pill>{suiteName}</Pill>
            <Pill>seed {experiment.seed}</Pill>
          </>
        )}
        {(experiment.repeats ?? 1) > 1 ? <Pill>{experiment.repeats} repeats</Pill> : null}
        {experiment.injection !== "none" ? <Pill tone="fail">{INJECTION_META[experiment.injection].label} injected</Pill> : null}
      </div>
      {experiment.status === "complete" ? (
        <div className="mt-4 flex flex-wrap gap-2">
          <Button
            variant="quiet"
            type="button"
            onClick={() => {
              const body = JSON.stringify(
                experimentBundle({
                  experiment,
                  suiteName,
                  insight: experimentInsight(experiment, names),
                  columns,
                  tasks: allTasks.map((task) => ({ id: task.id, name: task.name })),
                }),
                null,
                2,
              );
              downloadFile(`harnessbench-${fileSlug(experiment.name)}.json`, "application/json", body);
            }}
          >
            Export JSON
          </Button>
          <Button
            variant="quiet"
            type="button"
            onClick={() => {
              const body = experimentReport({
                experiment,
                suiteName,
                insight: experimentInsight(experiment, names),
                columns,
                tasks: allTasks.map((task) => ({ id: task.id, name: task.name })),
              });
              downloadFile(`harnessbench-${fileSlug(experiment.name)}.md`, "text/markdown", body);
            }}
          >
            Export report
          </Button>
        </div>
      ) : null}

      {experiment.status === "running" ? (
        <Panel className="mt-6">
          <p className="text-sm">
            Running the suite through each harness{(experiment.repeats ?? 1) > 1 ? `, ${experiment.repeats} times` : ""}. Grading happens after the attempt, not inside it.
          </p>
          <div className="relative mt-4 h-1 overflow-hidden rounded-full bg-raised">
            <div className="absolute inset-y-0 w-1/3 bg-brass" style={{ animation: "hb-slide 1.1s ease-in-out infinite" }} />
          </div>
        </Panel>
      ) : (
        <>
          {imported ? null : (
            <Panel className="mt-6 border-l-4 border-fail">
              <p className="text-sm">
                <span className="font-semibold">Simulated. No model ran.</span> A rule engine wrote these traces from the
                harness settings, so the numbers show how the page reads, not how a real agent behaves. Import a runs file
                from your own agent to measure.
              </p>
            </Panel>
          )}
          <Panel className="mt-6">
            <p className="text-base">{experimentInsight(experiment, names)}</p>
          </Panel>
          {columns.length > 1 ? (
            <Evidence comparisons={baselineComparisons(experiment)} name={(id) => harnessName(experiment, names, id)} />
          ) : null}
          <div className="mt-4 overflow-x-auto rounded-lg bg-surface shadow-ring">
            <table className="w-full min-w-[36rem] text-left text-sm">
              <thead>
                <tr className="border-b border-line text-muted">
                  <th className="px-4 py-3 font-medium">Metric</th>
                  {columns.map((column) => (
                    <th key={column.versionId} className="px-4 py-3 font-medium">
                      {column.name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.key} className="border-b border-line last:border-0">
                    <th className="px-4 py-3 font-normal text-muted">
                      {row.label}
                      {row.hint ? <span className="mt-1 block text-xs text-faint">{row.hint}</span> : null}
                    </th>
                    {columns.map((column) => (
                      <td key={column.versionId} className="px-4 py-3 font-mono tabular-nums">
                        {row.read(column)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {imported ? (
            <AdapterMetricsPanel
              runs={experiment.runs}
              harnesses={experiment.versionIds.map((id) => ({ id, name: harnessName(experiment, names, id) }))}
            />
          ) : null}
          <div className="mt-4">
            <CompareCharts
              cost={!costless && columns.every((column) => column.costReported)}
              rows={columns.map((column) => {
                const low = Math.round(column.successLow * 100);
                const high = Math.round(column.successHigh * 100);
                const mid = Math.round(column.successRate * 100);
                return {
                  name: chartLabel(
                    column.name,
                    columns.map((item) => item.name),
                  ),
                  success: mid,
                  cost: Number(column.avgCost.toFixed(2)),
                  successError: low === high ? undefined : ([Math.max(0, mid - low), Math.max(0, high - mid)] as [number, number]),
                };
              })}
            />
          </div>

          {experiment.harnesses?.length ? <HarnessDiff harnesses={experiment.harnesses} /> : null}

          <h2 className="mt-8 text-xl font-semibold">Task matrix</h2>
          <p className="mt-1 text-sm text-muted">
            {(experiment.repeats ?? 1) > 1
              ? "Each cell is every repeat of that task. Open it for a miss, or the first pass if they all held."
              : "Each cell is one attempt. Open it for the trace and the grader."}
            {differs.size
              ? ` ${differs.size} task${differs.size === 1 ? "" : "s"} differ from the baseline. They come first, marked Differs. Only these count as evidence.`
              : null}
          </p>
          <div className="mt-4 hidden overflow-x-auto rounded-lg bg-surface shadow-ring md:block">
            <table className="w-full min-w-[36rem] text-left text-sm">
              <thead>
                <tr className="border-b border-line text-muted">
                  <th className="px-4 py-3 font-medium">Task</th>
                  {columns.map((column) => (
                    <th key={column.versionId} className="px-4 py-3 font-medium">
                      {column.name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {tasks.map((task) => (
                  <tr key={task.id} className={cn("border-b border-line last:border-0", differs.has(task.id) && "bg-brass/5")}>
                    <th className="px-4 py-3 font-normal">
                      <span className="flex flex-wrap items-center gap-2">
                        {task.name}
                        {differs.has(task.id) ? <Pill tone="brass">Differs</Pill> : null}
                      </span>
                      <span className="mt-1 block text-xs text-faint">{task.family}</span>
                    </th>
                    {experiment.versionIds.map((versionId) => {
                      const runs = runsFor(experiment.runs, task.id, versionId);
                      return (
                        <td key={versionId} className="px-4 py-3">
                          <AttemptLink runs={runs} />
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="mt-4 flex flex-col gap-3 md:hidden">
            {tasks.map((task) => (
              <li key={task.id} className={cn("rounded-lg bg-surface p-4 shadow-ring", differs.has(task.id) && "bg-brass/5")}>
                <p className="flex flex-wrap items-center gap-2 font-medium">
                  {task.name}
                  {differs.has(task.id) ? <Pill tone="brass">Differs</Pill> : null}
                </p>
                <div className="mt-3 flex flex-col gap-2">
                  {experiment.versionIds.map((versionId) => (
                    <AttemptLink
                      key={versionId}
                      runs={runsFor(experiment.runs, task.id, versionId)}
                      label={names.get(versionId)}
                    />
                  ))}
                </div>
              </li>
            ))}
          </ul>

          <h2 className="mt-8 text-xl font-semibold">Failure mix</h2>
          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            {columns.map((column) => (
              <Panel key={column.versionId}>
                <h3 className="font-medium">{column.name}</h3>
                {categories.every((category) => !column.failures[category]) ? (
                  <p className="mt-3 text-sm text-muted">No failed attempts in this column.</p>
                ) : (
                  <ul className="mt-3 flex flex-col gap-3">
                    {categories.map((category) => {
                      const count = column.failures[category] ?? 0;
                      if (!count) return null;
                      const width = column.attempts ? (count / column.attempts) * 100 : 0;
                      return (
                        <li key={category}>
                          <div className="flex items-center justify-between text-sm">
                            <span>{FAILURE_META[category].label}</span>
                            <span className="font-mono tabular-nums">{count}</span>
                          </div>
                          <div className="mt-1 h-2 rounded-full bg-raised">
                            <div className="h-2 rounded-full bg-fail" style={{ width: `${width}%` }} />
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </Panel>
            ))}
          </div>
        </>
      )}
    </AppShell>
  );
}

/** Long config values (scripted outputs, prompts) would swamp the table. The full value is on hover and in Export JSON. */
const CELL_MAX = 160;

function HarnessDiff({ harnesses }: { harnesses: ImportedHarness[] }) {
  const rows = configDiff(harnesses);
  const supplied = harnesses.filter((harness) => harness.config).length;
  return (
    <>
      <h2 className="mt-8 text-xl font-semibold">What differs between harnesses</h2>
      <p className="mt-1 text-sm text-muted">
        {supplied === 0
          ? "The runs file supplied no configs, so this experiment cannot say what changed between harnesses."
          : supplied < harnesses.length
            ? "Some harnesses came without a config. Their column reads as missing."
            : rows.length
              ? "Config paths whose values differ. Anything not listed is the same in every harness. Paths some harness does not set come last: not set means unknown, not a change."
              : "The configs are identical. Any difference in outcome comes from something the configs do not record."}
      </p>
      {rows.length ? (
        <div className="mt-4 overflow-x-auto rounded-lg bg-surface shadow-ring">
          <table className="w-full min-w-[36rem] text-left text-sm">
            <thead>
              <tr className="border-b border-line text-muted">
                <th className="px-4 py-3 font-medium">Config path</th>
                {harnesses.map((harness) => (
                  <th key={harness.versionId} className="px-4 py-3 font-medium">
                    {harness.name}
                    <span className="mt-1 block font-mono text-xs text-faint">{harness.hash ?? "no config"}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, 40).map((row) => (
                <tr key={row.path} className="border-b border-line last:border-0">
                  <th className="px-4 py-3 font-mono text-xs font-normal text-muted">{row.path}</th>
                  {row.values.map((value, index) => (
                    <td
                      key={harnesses[index].versionId}
                      className={cn("px-4 py-3 font-mono text-xs break-all", value === NOT_SET && "italic text-faint")}
                      title={value.length > CELL_MAX ? value.slice(0, 2000) : undefined}
                    >
                      {value.length > CELL_MAX ? `${value.slice(0, CELL_MAX - 1)}…` : value}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {rows.length > 40 ? <p className="px-4 py-3 text-xs text-faint">{rows.length - 40} more paths differ. Export JSON for all of them.</p> : null}
        </div>
      ) : null}
    </>
  );
}

function Evidence({ comparisons, name }: { comparisons: PairedComparison[]; name: (id: string) => string }) {
  return (
    <>
      <h2 className="mt-8 text-xl font-semibold">Is the difference real?</h2>
      <p className="mt-1 max-w-3xl text-sm text-muted">
        Every harness ran the same tasks, so only the tasks where they disagree count as evidence. The test is a paired one:
        exact McNemar with one attempt per task, a sign-flip permutation test on per-task pass-rate differences with repeats. Below p = 0.05 the
        difference is unlikely to be chance. At least 6 disagreeing tasks, all one way, are needed to get there. With
        more than one candidate, p is Holm-adjusted so that one lucky comparison does not read as a win. The result covers
        these tasks only.
      </p>
      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        {comparisons.map((comparison) => {
          const base = name(comparison.baselineId);
          const cand = name(comparison.candidateId);
          const differ = comparison.candidateBetter + comparison.baselineBetter;
          return (
            <Panel key={comparison.candidateId}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="min-w-0 font-medium break-words">
                  {cand} <span className="text-muted">vs</span> {base}
                </h3>
                <Pill tone={comparison.significant ? "pass" : "brass"}>
                  {comparison.significant ? "Holds" : differ ? "Could be chance" : "No evidence"}
                </Pill>
              </div>
              <dl className="mt-4 grid grid-cols-3 gap-3 text-sm">
                <div>
                  <dt className="text-muted">Tasks that differ</dt>
                  <dd className="mt-1 font-mono tabular-nums">
                    {differ} of {comparison.tasks}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted">Split</dt>
                  <dd className="mt-1 font-mono tabular-nums">
                    {comparison.candidateBetter}–{comparison.baselineBetter}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted">Paired test</dt>
                  <dd className="mt-1 font-mono tabular-nums">
                    {formatP(comparison.adjustment === "holm" ? comparison.pAdjusted : comparison.p)}
                    {comparison.adjustment === "holm" ? " (Holm)" : ""}
                  </dd>
                </div>
              </dl>
              <p className="mt-4 text-sm text-muted">{evidenceSentence(comparison, base, cand)}</p>
            </Panel>
          );
        })}
      </div>
    </>
  );
}

function withSpread(point: string, band: string | null): string {
  return band ? `${point} · ${band}` : point;
}

/**
 * Task ids whose pass rate under some candidate differs from the baseline's (the first version).
 * Same rule as the verdict engine's paired test: repeats are averaged into a per-task pass rate.
 */
function differingTasks(runs: ExecutionRun[], versionIds: string[]): Set<string> {
  const [baseline, ...candidates] = versionIds;
  const rates = new Map<string, { passed: number; total: number }>();
  for (const run of runs) {
    const key = `${run.taskId}\u0000${run.harnessVersionId}`;
    const entry = rates.get(key) ?? { passed: 0, total: 0 };
    entry.total += 1;
    if (run.evaluation.passed) entry.passed += 1;
    rates.set(key, entry);
  }
  const rate = (taskId: string, versionId: string) => {
    const entry = rates.get(`${taskId}\u0000${versionId}`);
    return entry ? entry.passed / entry.total : null;
  };
  const out = new Set<string>();
  if (!baseline) return out;
  for (const taskId of new Set(runs.map((run) => run.taskId))) {
    const base = rate(taskId, baseline);
    if (base === null) continue;
    if (candidates.some((id) => {
      const other = rate(taskId, id);
      return other !== null && other !== base;
    })) {
      out.add(taskId);
    }
  }
  return out;
}

function runsFor(runs: ExecutionRun[], taskId: string, versionId: string): ExecutionRun[] {
  return runs
    .filter((run) => run.taskId === taskId && run.harnessVersionId === versionId)
    .sort((a, b) => (a.trial ?? 0) - (b.trial ?? 0));
}

function AttemptLink({ runs, label }: { runs: ExecutionRun[]; label?: string }) {
  if (!runs.length) return <span className="text-faint">—</span>;
  const passed = runs.filter((run) => run.evaluation.passed).length;
  const focus = runs.find((run) => !run.evaluation.passed) ?? runs[0];
  const many = runs.length > 1;
  const tone = passed === runs.length ? "pass" : passed === 0 ? "fail" : "brass";
  const title = many ? `${passed}/${runs.length}` : passed ? "Passed" : "Failed";
  const detail = many
    ? passed === runs.length
      ? "Stable"
      : temperatureMoved(focus)
        ? "Temperature"
        : focus.diagnosis
          ? FAILURE_META[focus.diagnosis.category].label
          : "Spread"
    : focus.diagnosis
      ? FAILURE_META[focus.diagnosis.category].label
      : focus.recoveredFrom
        ? "Recovered"
        : "Clean";
  return (
    <Link
      to="/runs/$runId"
      params={{ runId: focus.id }}
      className={label ? "flex items-center justify-between gap-3" : "block"}
    >
      {label ? <span className="text-sm text-muted">{label}</span> : null}
      <span className={label ? "text-right" : undefined}>
        <Pill tone={tone}>{title}</Pill>
        <span className="mt-1 block text-xs text-faint">{detail}</span>
      </span>
    </Link>
  );
}

function temperatureMoved(run: ExecutionRun): boolean {
  return run.events.some((event) => event.payload.reason === "flake");
}

function failureCategories(columns: ReturnType<typeof summarize>[]): FailureCategory[] {
  const set = new Set<FailureCategory>();
  for (const column of columns) {
    for (const key of Object.keys(column.failures)) set.add(key as FailureCategory);
  }
  return [...set];
}

function chartLabel(name: string, all: string[]): string {
  const base = name.replace(/ v\d+$/, "");
  const shared = all.filter((item) => item.replace(/ v\d+$/, "") === base).length > 1;
  if (!shared) return base;
  const version = name.match(/v\d+$/)?.[0] ?? "";
  const short = base
    .replace("Generation-only", "Gen")
    .replace("Verify-and-repair", "Verify")
    .replace("Retrieval harness", "Retrieval")
    .replace("Chat loop", "Chat");
  return `${short} ${version}`.trim();
}

function rate(value: number | null): string {
  return value == null ? "n/a" : pct(value);
}

/** Optional: recovery rate, unbiased pass@k, tool-call accuracy, efficiency and hallucination rate, read from the imported traces. */
function AdapterMetricsPanel({ runs, harnesses }: { runs: ExecutionRun[]; harnesses: { id: string; name: string }[] }) {
  const metrics = harnesses.map((harness) => ({ ...harness, m: adapterMetrics(runs, harness.id) }));
  const k = minOf(metrics.map((item) => item.m.k));
  const lines: { label: string; hint: string; read: (m: ReturnType<typeof adapterMetrics>) => string }[] = [
    { label: "pass@1", hint: "Unbiased, averaged over tasks.", read: (m) => rate(m.passAt1) },
    {
      label: k >= 2 ? `pass@${k}` : "pass@k",
      hint: k >= 2 ? "Chance at least one of k attempts passes. Unbiased estimator 1 − C(n−c, k)/C(n, k)." : "Needs at least 2 attempts per task.",
      read: (m) => (k >= 2 ? rate(adapterMetrics(runs, m.versionId, k).passAtK) : "n/a"),
    },
    {
      label: "Recovery rate",
      hint: "Runs that saw a tool error, then a later successful tool event, and passed.",
      read: (m) => (m.recovery.rate == null ? "no tool errors" : `${pct(m.recovery.rate)} · ${m.recovery.recovered}/${m.recovery.opportunities}`),
    },
    {
      label: "Tool-call accuracy",
      hint: "Calls not marked unknown_tool or invalid_args.",
      read: (m) => (m.toolAccuracy.rate == null ? "no tool calls" : `${pct(m.toolAccuracy.rate)} · ${m.toolAccuracy.accurate}/${m.toolAccuracy.calls}`),
    },
    {
      label: "Efficiency",
      hint: "Passing runs per 1,000 tokens. Needs tokens on every run.",
      read: (m) =>
        m.efficiency.perThousandTokens == null
          ? m.efficiency.runs
            ? "tokens not reported"
            : "n/a"
          : `${m.efficiency.perThousandTokens.toFixed(2)} · ${m.efficiency.passed}/${tokens(m.efficiency.tokens)}`,
    },
    {
      label: "Hallucination rate",
      hint: "Runs that called an unregistered tool, or that the runs file marks outcome.hallucinated. Lower is better.",
      read: (m) =>
        m.hallucination.rate == null
          ? "n/a"
          : `${pct(m.hallucination.rate)} · ${m.hallucination.hallucinated}/${m.hallucination.runs}${
              m.hallucination.judged < m.hallucination.runs ? ` · ${m.hallucination.judged} judged` : ""
            }`,
    },
  ];
  return (
    <details className="mt-4 rounded-lg bg-surface shadow-ring">
      <summary className="cursor-pointer px-4 py-3 text-sm font-medium">Adapter metrics</summary>
      <p className="px-4 text-xs text-faint">
        Descriptive, from the imported traces. Not tested for significance. Ported from keel.
      </p>
      <div className="overflow-x-auto">
        <table className="mt-2 w-full min-w-[36rem] text-left text-sm">
          <tbody>
            {lines.map((line) => (
              <tr key={line.label} className="border-t border-line">
                <th className="px-4 py-3 font-normal text-muted">
                  {line.label}
                  <span className="mt-1 block text-xs text-faint">{line.hint}</span>
                </th>
                {metrics.map((item) => (
                  <td key={item.id} className="px-4 py-3 font-mono tabular-nums">
                    <span className="block text-xs text-faint">{item.name}</span>
                    {line.read(item.m)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}
