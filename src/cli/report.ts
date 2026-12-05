#!/usr/bin/env -S node --experimental-strip-types --no-warnings
/**
 * harnessbench-report: the full report for a runs file, outside the web app.
 *
 *   npm run report -- runs.json [--baseline <id>] [--format markdown|json] [--tasks flipped|all|none]
 *                                [--flips <n>] [--out <file>]
 *
 * Markdown (default) has the app's export (verdict, metrics, task table) plus adapter metrics,
 * what changed between the configs, and failure causes with the trace events each one cites.
 * JSON has the same parts as data. Files of any size are read; the 2.5 MB limit is the app's.
 *
 * Exit codes: 0 report written; 2 bad arguments or input.
 */
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseRunsFile } from "../lib/harness/ingest.ts";
import { fullReport, type TaskRows } from "../lib/harness/report.ts";

const USAGE = `Usage: harnessbench-report <runs.json|-> [options]

Options:
  --baseline <id>            harness to compare against (default: first harness in the file)
  --format markdown|json     output format (default markdown)
  --tasks flipped|all|none   task table rows (default flipped: tasks where the harnesses differ)
  --flips <n>                flipped tasks listed per comparison under failure causes (default 20)
  --out <file>               write to a file instead of stdout
  -h, --help                 show this help
`;

type Args = {
  file: string;
  baseline?: string;
  format: "markdown" | "json";
  tasks: TaskRows;
  flips: number;
  out?: string;
};

function fail(message: string): never {
  process.stderr.write(`harnessbench-report: ${message}\n`);
  process.exit(2);
}

export function parseArgs(argv: string[]): Args {
  const args: Args = { file: "-", format: "markdown", tasks: "flipped", flips: 20 };
  let fileSet = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      const next = argv[++i];
      if (next === undefined) fail(`${arg} needs a value`);
      return next;
    };
    switch (arg) {
      case "-h":
      case "--help":
        process.stdout.write(USAGE);
        return process.exit(0);
      case "--baseline":
        args.baseline = value();
        break;
      case "--format": {
        const format = value();
        if (format !== "markdown" && format !== "json") fail("--format must be markdown or json");
        args.format = format;
        break;
      }
      case "--tasks": {
        const tasks = value();
        if (tasks !== "flipped" && tasks !== "all" && tasks !== "none")
          fail("--tasks must be flipped, all or none");
        args.tasks = tasks;
        break;
      }
      case "--flips": {
        const flips = Number(value());
        if (!Number.isInteger(flips) || flips < 0) fail("--flips needs a whole number, 0 or more");
        args.flips = flips;
        break;
      }
      case "--out":
        args.out = value();
        break;
      default:
        if (arg.startsWith("-") && arg !== "-") fail(`unknown option ${arg}\n\n${USAGE}`);
        if (fileSet) fail("give one runs file");
        args.file = arg;
        fileSet = true;
    }
  }
  return args;
}

/** Puts the chosen baseline first, so every comparison is against it. */
export function withBaseline(raw: unknown, baseline: string | undefined): unknown {
  if (baseline === undefined) return raw;
  const file = raw as { harnesses?: { id?: unknown }[] };
  if (!Array.isArray(file.harnesses)) return raw;
  const index = file.harnesses.findIndex((harness) => harness?.id === baseline);
  if (index < 0) {
    const ids = file.harnesses.map((harness) => String(harness?.id)).join(", ");
    fail(`no harness with id "${baseline}" (the file has: ${ids})`);
  }
  const harnesses = [file.harnesses[index], ...file.harnesses.filter((_, i) => i !== index)];
  return { ...file, harnesses };
}

function main(argv: string[]): void {
  const args = parseArgs(argv);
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
    fail(`not JSON: ${(error as Error).message}`);
  }
  if ((raw as { kind?: unknown })?.kind !== "harnessbench-runs") {
    fail(
      'expected a runs file ({"kind": "harnessbench-runs"}). Convert Inspect logs with npm run import:inspect first.',
    );
  }
  const parsed = parseRunsFile(withBaseline(raw, args.baseline), undefined, { maxChars: Infinity });
  if ("error" in parsed) fail(parsed.error);
  const report = fullReport(parsed.experiment, { tasks: args.tasks, flips: args.flips });
  const body = args.format === "json" ? `${JSON.stringify(report, null, 2)}\n` : report.markdown;
  if (args.out) writeFileSync(args.out, body);
  else process.stdout.write(body);
}

const invoked = process.argv[1] ? realpathSync(process.argv[1]) : "";
if (invoked === realpathSync(fileURLToPath(import.meta.url))) main(process.argv.slice(2));
