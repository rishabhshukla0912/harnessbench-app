#!/usr/bin/env -S node --experimental-strip-types --no-warnings
/**
 * harnessbench-power: how many tasks and samples does a comparison need?
 *
 *   node --experimental-strip-types src/cli/power.ts --tasks 22 --samples 8 --gain 0.10 [--bar 0.10]
 *
 * Simulates suites with a real gain and runs each through the verdict engine. Prints JSON, or a
 * table with --format markdown. Several values for --tasks or --samples (comma-separated) give a grid.
 * Exit codes: 0 printed; 2 bad arguments.
 */
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { simulatePower, type PowerResult } from "../lib/verdict/power.ts";

const USAGE = `Usage: harnessbench-power --tasks <n[,n...]> --samples <n[,n...]> --gain <x> [options]

Options:
  --gain <x>             true relative gain of the candidate (0.10 = +10%)
  --base-rate <lo,hi>    baseline pass probability per task, uniform (default 0.2,0.8)
  --bar <x>              also report how often the bar clears: relative-gain lower bound at least x
  --alpha <x>            significance level (default 0.05)
  --draws <n>            simulated suites per cell (default 500)
  --seed <n>             seed (default 20261205)
  --format json|markdown (default json)
`;

function fail(message: string): never {
  process.stderr.write(`harnessbench-power: ${message}\n`);
  process.exit(2);
}

function list(flag: string, value: string | undefined): number[] {
  if (!value) fail(`${flag} needs a value`);
  const out = value.split(",").map(Number);
  if (out.some((n) => !Number.isInteger(n) || n < 1)) fail(`${flag} needs positive integers, got "${value}"`);
  return out;
}

function num(flag: string, value: string | undefined): number {
  const n = Number(value);
  if (value === undefined || !Number.isFinite(n)) fail(`${flag} needs a number`);
  return n;
}

export function main(argv: string[]): PowerResult[] {
  let tasks: number[] | null = null;
  let samples: number[] | null = null;
  let gain: number | null = null;
  let baseRate = { low: 0.2, high: 0.8 };
  let bar: number | null = null;
  let alpha = 0.05;
  let draws = 500;
  let seed = 20261205;
  let format: "json" | "markdown" = "json";
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = argv[i + 1];
    switch (arg) {
      case "-h":
      case "--help":
        process.stdout.write(USAGE);
        process.exit(0);
        break;
      case "--tasks":
        tasks = list(arg, value);
        i++;
        break;
      case "--samples":
        samples = list(arg, value);
        i++;
        break;
      case "--gain":
        gain = num(arg, value);
        i++;
        break;
      case "--base-rate": {
        const [low, high] = (value ?? "").split(",").map(Number);
        if (!(low >= 0 && high <= 1 && low <= high)) fail("--base-rate needs lo,hi within 0 to 1");
        baseRate = { low, high };
        i++;
        break;
      }
      case "--bar":
        bar = num(arg, value);
        i++;
        break;
      case "--alpha":
        alpha = num(arg, value);
        i++;
        break;
      case "--draws":
        draws = list(arg, value)[0];
        i++;
        break;
      case "--seed":
        seed = num(arg, value);
        i++;
        break;
      case "--format":
        if (value !== "json" && value !== "markdown") fail("--format must be json or markdown");
        format = value;
        i++;
        break;
      default:
        fail(`unknown option ${arg}\n\n${USAGE}`);
    }
  }
  if (!tasks || !samples || gain === null) fail(`--tasks, --samples and --gain are required\n\n${USAGE}`);
  const results: PowerResult[] = [];
  try {
    for (const t of tasks)
      for (const s of samples)
        results.push(
          simulatePower({ tasks: t, samples: s, gain, baseRate, draws, seed, alpha, ...(bar !== null ? { bar: { minRelativeGain: bar, tokensNotHigher: false } } : {}) }),
        );
  } catch (error) {
    fail((error as Error).message);
  }
  if (format === "json") process.stdout.write(`${JSON.stringify(results, null, 2)}\n`);
  else {
    const pct = (x: number | null) => (x === null ? "" : `${(x * 100).toFixed(1)}%`);
    const lines = [
      `Power for a true +${(gain * 100).toFixed(0)}% relative gain, baseline pass rate uniform ${baseRate.low} to ${baseRate.high}, ${draws} simulated suites per row.`,
      "",
      `| Tasks | Samples | Significant (p < ${alpha}) |${bar !== null ? ` Clears the bar (lower bound ≥ +${(bar * 100).toFixed(0)}%) |` : ""} Wrong direction |`,
      `| --- | --- | --- |${bar !== null ? " --- |" : ""} --- |`,
      ...results.map((r) => `| ${r.tasks} | ${r.samples} | ${pct(r.significant)} |${bar !== null ? ` ${pct(r.barCleared)} |` : ""} ${pct(r.wrongDirection)} |`),
    ];
    process.stdout.write(`${lines.join("\n")}\n`);
  }
  return results;
}

const invoked = process.argv[1] ? realpathSync(process.argv[1]) : "";
if (invoked === realpathSync(fileURLToPath(import.meta.url))) main(process.argv.slice(2));
