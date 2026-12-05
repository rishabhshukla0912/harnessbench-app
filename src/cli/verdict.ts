#!/usr/bin/env -S node --experimental-strip-types --no-warnings
/**
 * harnessbench-verdict: JSON in, JSON (or Markdown) out.
 *
 *   node --experimental-strip-types src/cli/verdict.ts [file|-] [options]
 *
 * Input is either a verdict input ({"kind": "harnessbench-verdict-input", "results": [...]})
 * or a full runs file ({"kind": "harnessbench-runs", ...}), which is graded the same way the
 * app grades it. See docs/verdict-engine.md.
 *
 * Exit codes: 0 verdict written; 1 --fail-on-regression and a candidate is significantly
 * worse than the baseline (adjusted p); 2 bad arguments or input.
 */
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  verdict,
  VERDICT_INPUT_KIND,
  type AttemptResult,
  type Verdict,
  type VerdictInput,
} from "../lib/verdict/index.ts";
import { formatP } from "../lib/verdict/paired-test.ts";

/** The parts of an imported experiment this command reads. */
type Experiment = {
  id: string;
  versionIds: string[];
  harnesses?: { versionId: string; name: string }[];
  runs: { taskId: string; harnessVersionId: string; evaluation: { passed: boolean }; tokens?: number; costUsd?: number }[];
};

const USAGE = `Usage: harnessbench-verdict [file|-] [options]

Reads JSON from the file, or stdin when the file is "-" or missing.

Options:
  --baseline <id>            harness to compare against (default: first harness)
  --seed <n>                 bootstrap seed, 0 to 4294967295 (default 20261205)
  --resamples <n>            bootstrap resamples, at least 2000 (default 2000)
  --alpha <x>                significance level (default 0.05)
  --level <x>                interval level (default 0.95)
  --min-relative-gain <x>    add a bar: relative-gain lower bound at least x (0.10 = +10%)
  --allow-more-tokens        with a bar, do not require tokens to be not higher
  --all-pairs                compare every pair of harnesses, Holm-adjusted across all pairs,
                             so the result does not depend on the choice of baseline
  --format json|markdown     output format (default json)
  --fail-on-regression       exit 1 when a candidate is significantly worse
  -h, --help                 show this help
`;

type Args = {
  file: string;
  format: "json" | "markdown";
  failOnRegression: boolean;
  overrides: Partial<VerdictInput>;
  minGain?: number;
  allowMoreTokens: boolean;
};

function fail(message: string): never {
  process.stderr.write(`harnessbench-verdict: ${message}\n`);
  process.exit(2);
}

function number(flag: string, value: string | undefined): number {
  if (value === undefined) fail(`${flag} needs a value`);
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) fail(`${flag} needs a number, got "${value}"`);
  return parsed;
}

export function parseArgs(argv: string[]): Args {
  const args: Args = {
    file: "-",
    format: "json",
    failOnRegression: false,
    overrides: {},
    allowMoreTokens: false,
  };
  let fileSet = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    switch (arg) {
      case "-h":
      case "--help":
        process.stdout.write(USAGE);
        process.exit(0);
        break;
      case "--baseline":
        args.overrides.baseline = argv[++i] ?? fail("--baseline needs a value");
        break;
      case "--seed":
        args.overrides.seed = number(arg, argv[++i]);
        break;
      case "--resamples":
        args.overrides.resamples = number(arg, argv[++i]);
        break;
      case "--alpha":
        args.overrides.alpha = number(arg, argv[++i]);
        break;
      case "--level":
        args.overrides.level = number(arg, argv[++i]);
        break;
      case "--min-relative-gain":
        args.minGain = number(arg, argv[++i]);
        break;
      case "--allow-more-tokens":
        args.allowMoreTokens = true;
        break;
      case "--format": {
        const value = argv[++i];
        if (value !== "json" && value !== "markdown") fail(`--format must be json or markdown`);
        args.format = value;
        break;
      }
      case "--fail-on-regression":
        args.failOnRegression = true;
        break;
      case "--all-pairs":
        args.overrides.pairs = "all";
        break;
      default:
        if (arg.startsWith("-") && arg !== "-") fail(`unknown option ${arg}\n\n${USAGE}`);
        if (fileSet) fail("only one input file");
        args.file = arg;
        fileSet = true;
    }
  }
  return args;
}

/** The input, and display names by harness id when the file gives them (runs files do). */
type Loaded = { input: VerdictInput; names: Map<string, string> };

async function toInput(raw: unknown): Promise<Loaded> {
  if (!raw || typeof raw !== "object") fail("input must be a JSON object");
  const kind = (raw as { kind?: unknown }).kind;
  if (kind === "harnessbench-runs") {
    // Loaded lazily: grading a runs file needs zod (npm ci). Verdict inputs need nothing.
    // A computed specifier, so the packaged build (packages/verdict) does not pull in the app and zod.
    const ingestModule = "../lib/harness/ingest.ts";
    let parseRunsFile: (
      raw: unknown,
      now?: string,
      options?: { maxChars?: number },
    ) => { experiment: Experiment } | { error: string };
    try {
      ({ parseRunsFile } = await import(ingestModule));
    } catch {
      fail("grading a runs file needs a harnessbench-app checkout (npm ci). This build reads verdict inputs only.");
    }
    // The browser-storage limit is the app's. The CLI reads files of any size.
    const parsed = parseRunsFile(raw, undefined, { maxChars: Infinity });
    if ("error" in parsed) fail(`runs file: ${parsed.error}`);
    const { experiment } = parsed;
    // Version ids are "<experiment id>:<harness id from the file>". Report the file's ids.
    const fileId = (versionId: string) => versionId.slice(experiment.id.length + 1);
    const results: AttemptResult[] = experiment.runs.map((run) => ({
      task: run.taskId,
      harness: fileId(run.harnessVersionId),
      passed: run.evaluation.passed,
      tokens: run.tokens,
      costUsd: run.costUsd,
    }));
    const names = new Map(
      (experiment.harnesses ?? []).map((harness) => [fileId(harness.versionId), harness.name]),
    );
    return { input: { results, harnesses: experiment.versionIds.map(fileId) }, names };
  }
  if (kind !== undefined && kind !== VERDICT_INPUT_KIND) fail(`unknown kind "${String(kind)}"`);
  return { input: raw as VerdictInput, names: new Map() };
}

const pct = (x: number) => (Number.isFinite(x) ? `${(x * 100).toFixed(1)}%` : "unbounded");

export function toMarkdown(v: Verdict, names: Map<string, string> = new Map()): string {
  const name = (id: string) => names.get(id) ?? id;
  const lines: string[] = ["## HarnessBench verdict", ""];
  lines.push(
    "| Harness | Tasks | Passed | Pass rate | 95% task bootstrap |",
    "| --- | --- | --- | --- | --- |",
  );
  for (const h of v.harnesses) {
    const band = h.interval ? `${pct(h.interval.low)} to ${pct(h.interval.high)}` : "n/a";
    lines.push(
      `| ${name(h.harness)}${h.harness === v.baseline ? " (baseline)" : ""} | ${h.tasks} | ${h.successes}/${h.attempts} | ${pct(h.passRate)} | ${band} |`,
    );
  }
  lines.push("");
  for (const c of v.comparisons) {
    const p =
      v.multiplicity.method === "holm"
        ? `${formatP(c.p)}, Holm-adjusted ${formatP(c.pAdjusted).replace("p ", "")}`
        : formatP(c.p);
    const cand = name(c.candidate);
    const base = name(c.baseline);
    const call = c.significant
      ? `unlikely to be chance (${c.leader === "candidate" ? cand : base} leads)`
      : "could be chance";
    lines.push(
      `**${cand} vs ${base}:** ${c.candidateBetter} tasks favor ${cand}, ${c.baselineBetter} favor ${base}, ${c.same} the same (${c.method === "mcnemar" ? "exact McNemar" : "sign-flip permutation test over tasks"}, ${p}). ${call[0].toUpperCase()}${call.slice(1)}.`,
    );
    if (c.difference)
      lines.push(
        `Difference in pass rate: ${pct(c.difference.estimate)} (${pct(c.difference.low)} to ${pct(c.difference.high)}).`,
      );
    if (c.relativeGain)
      lines.push(
        `Relative gain: ${pct(c.relativeGain.estimate)} (${pct(c.relativeGain.low)} to ${pct(c.relativeGain.high)}).`,
      );
    if (c.bar)
      lines.push(
        `Bar (relative-gain lower bound at least ${pct(c.bar.minRelativeGain)}): ${c.bar.cleared ? "cleared" : "not cleared"}, ${c.bar.reason}.`,
      );
    lines.push("");
  }
  lines.push(
    `Seed ${v.seed}, ${v.resamples} resamples, ${v.intervalMethod} interval, engine ${v.engine}. ${v.notes.join(" ")}`,
  );
  return `${lines.join("\n")}\n`;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  let text: string;
  try {
    text = readFileSync(args.file === "-" ? 0 : args.file, "utf8");
  } catch (error) {
    fail(`cannot read ${args.file}: ${(error as Error).message}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    fail(`not valid JSON: ${(error as Error).message}`);
  }
  const loaded = await toInput(raw);
  const input = { ...loaded.input, ...args.overrides };
  if (args.minGain !== undefined)
    input.bar = { minRelativeGain: args.minGain, tokensNotHigher: !args.allowMoreTokens };
  let result: Verdict;
  try {
    result = verdict(input);
  } catch (error) {
    fail((error as Error).message);
  }
  // JSON keeps the engine's ids; a runs file's display names ride along as `names`.
  const json = loaded.names.size ? { ...result, names: Object.fromEntries(loaded.names) } : result;
  process.stdout.write(
    args.format === "markdown"
      ? toMarkdown(result, loaded.names)
      : `${JSON.stringify(json, null, 2)}\n`,
  );
  // A regression is a candidate significantly worse than the baseline. With --all-pairs, pairs
  // without the baseline do not count.
  if (
    args.failOnRegression &&
    result.comparisons.some(
      (c) => c.baseline === result.baseline && c.significant && c.leader === "baseline",
    )
  )
    process.exit(1);
}

function invokedDirectly(): boolean {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (invokedDirectly()) await main();
