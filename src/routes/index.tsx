import { createFileRoute, Link } from "@tanstack/react-router";
import { AppShell } from "@/components/shell";
import { Metric, Panel, Pill } from "@/components/bits";
import { versionNames } from "@/lib/harness/data";
import { baselineComparisons, experimentInsight, harnessName, pct, summarize } from "@/lib/harness/metrics";
import { formatP } from "@/lib/harness/stats";
import { useBench } from "@/lib/harness/store";

export const Route = createFileRoute("/")({
  component: Overview,
});

function Overview() {
  const experiments = useBench((state) => state.experiments);
  const configs = useBench((state) => state.configs);
  const names = versionNames(configs, experiments);
  const featured = experiments.find((item) => item.source === "imported" && item.runs.length);
  const demos = experiments.filter((item) => item.source !== "imported" && item.runs.length).slice(0, 2);

  const columns = featured
    ? featured.versionIds.map((id) => summarize(featured.runs, id, harnessName(featured, names, id)))
    : [];
  const comparison = featured ? baselineComparisons(featured)[0] : undefined;
  const base = columns[0];
  const cand = columns[1];
  const differ = comparison ? comparison.candidateBetter + comparison.baselineBetter : 0;

  return (
    <AppShell>
      <p className="font-mono text-xs tracking-widest text-brass uppercase">Workspace</p>
      <h1 className="mt-2 max-w-3xl text-3xl font-semibold tracking-tight md:text-5xl">
        Did your harness change actually help?
      </h1>
      <p className="mt-4 max-w-2xl text-base text-muted">
        Import runs recorded from your own agent under two harness versions. HarnessBench grades them with a checklist,
        shows what changed between the configs, names failures only when a trace event supports it, and tells you when a
        difference could still be chance.
      </p>
      <div className="mt-6 flex flex-wrap gap-2">
        <Link to="/experiments" className="inline-flex h-11 items-center rounded-md bg-brass px-4 text-sm font-medium text-brass-ink">
          Import your runs
        </Link>
        {featured ? (
          <Link
            to="/experiments/$experimentId"
            params={{ experimentId: featured.id }}
            className="inline-flex h-11 items-center rounded-md bg-raised px-4 text-sm font-medium"
          >
            Open the sample import
          </Link>
        ) : null}
      </div>
      <p className="mt-3 text-sm text-muted">
        Your runs never leave this browser. Nothing is uploaded, and the page makes no third-party requests.
      </p>

      {featured && base && cand && comparison ? (
        <>
          <div className="mt-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Metric label={`${base.name} (baseline)`} value={pct(base.successRate)} detail={`${base.successes} of ${base.attempts} attempts`} />
            <Metric label={cand.name} value={pct(cand.successRate)} detail={`${cand.successes} of ${cand.attempts} attempts`} />
            <Metric label="Tasks that differ" value={`${differ} of ${comparison.tasks}`} detail="Only these count as evidence" />
            <Metric
              label="Paired test"
              value={formatP(comparison.p)}
              detail={comparison.significant ? "Unlikely to be chance" : "Could be chance"}
            />
          </div>
          <Panel className="mt-6">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm text-muted">{featured.name}</p>
              <Pill tone="brass">Imported runs</Pill>
            </div>
            <p className="mt-2 text-base">{experimentInsight(featured, names)}</p>
          </Panel>
        </>
      ) : null}

      <ol className="mt-8 grid gap-4 md:grid-cols-3">
        {[
          ["Record", "Log each attempt from your agent as a trace: tool calls, results, errors, test runs, the final answer. Same tasks on every harness."],
          ["Import", "Load the runs file. The checklist grades reported outcomes only. Config hashes pin exactly which harness produced each column."],
          ["Decide", "Read what changed, which tasks flipped, and whether the flips clear a paired test. Below 6 one-sided flips, nothing can."],
        ].map(([title, body], index) => (
          <li key={title} className="rounded-lg bg-surface p-4 shadow-ring">
            <p className="font-mono text-xs text-brass">0{index + 1}</p>
            <h2 className="mt-2 text-lg font-semibold">{title}</h2>
            <p className="mt-2 text-sm text-muted">{body}</p>
          </li>
        ))}
      </ol>

      {demos.length ? (
        <Panel className="mt-8">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-semibold">Demo studies</h2>
            <Pill tone="fail">Simulated</Pill>
          </div>
          <p className="mt-2 max-w-2xl text-sm text-muted">
            These come from a built-in rule engine, not a model. They show how the pages read with more tasks. Do not quote
            their numbers.
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            {demos.map((demo) => (
              <Link
                key={demo.id}
                to="/experiments/$experimentId"
                params={{ experimentId: demo.id }}
                className="inline-flex h-11 items-center rounded-md bg-raised px-4 text-sm font-medium"
              >
                {demo.name}
              </Link>
            ))}
          </div>
        </Panel>
      ) : null}
    </AppShell>
  );
}
