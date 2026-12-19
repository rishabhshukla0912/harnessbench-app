#!/usr/bin/env -S node --experimental-strip-types --no-warnings
/**
 * GitHub Action entrypoint for action.yml.
 *
 * Wraps src/cli/verdict.ts, writes structured outputs to GITHUB_OUTPUT,
 * appends a Markdown summary to GITHUB_STEP_SUMMARY, and exits with the
 * verdict CLI's exit code (0 pass, 1 regression with --fail-on-regression, 2 error).
 */

import { spawnSync } from "node:child_process";
import { appendFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { toMarkdown } from "../src/cli/verdict.ts";
import type { Verdict } from "../src/lib/verdict/index.ts";

type VerdictPayload = Verdict & { names?: Record<string, string> };

function isTrue(value: string | undefined, defaultValue: boolean): boolean {
  if (value === undefined || value.trim() === "") return defaultValue;
  const norm = value.trim().toLowerCase();
  return norm === "true" || norm === "1" || norm === "yes";
}

function writeOutput(file: string | undefined, key: string, value: string): void {
  if (!file) return;
  if (value.includes("\n")) {
    const delimiter = `HB_EOF_${process.pid}_${Date.now()}`;
    appendFileSync(file, `${key}<<${delimiter}\n${value}\n${delimiter}\n`, "utf8");
  } else {
    appendFileSync(file, `${key}=${value}\n`, "utf8");
  }
}

export function buildVerdictArgs(env: NodeJS.ProcessEnv): string[] {
  const runsFile = env.INPUT_RUNS_FILE?.trim();
  if (!runsFile) {
    throw new Error("INPUT_RUNS_FILE is required.");
  }
  const args: string[] = [runsFile, "--format", "json"];
  if (env.INPUT_BASELINE?.trim()) args.push("--baseline", env.INPUT_BASELINE.trim());
  if (env.INPUT_ALPHA?.trim()) args.push("--alpha", env.INPUT_ALPHA.trim());
  if (env.INPUT_LEVEL?.trim()) args.push("--level", env.INPUT_LEVEL.trim());
  if (env.INPUT_SEED?.trim()) args.push("--seed", env.INPUT_SEED.trim());
  if (env.INPUT_RESAMPLES?.trim()) args.push("--resamples", env.INPUT_RESAMPLES.trim());
  if (env.INPUT_MIN_RELATIVE_GAIN?.trim()) {
    args.push("--min-relative-gain", env.INPUT_MIN_RELATIVE_GAIN.trim());
  }
  if (isTrue(env.INPUT_ALLOW_MORE_TOKENS, false)) args.push("--allow-more-tokens");
  if (isTrue(env.INPUT_ALL_PAIRS, false)) args.push("--all-pairs");
  if (isTrue(env.INPUT_FAIL_ON_REGRESSION, true)) args.push("--fail-on-regression");
  return args;
}

export function runVerdictAction(env: NodeJS.ProcessEnv = process.env): number {
  const outputFile = env.GITHUB_OUTPUT;
  const summaryFile = env.GITHUB_STEP_SUMMARY;
  const writeSummary = isTrue(env.INPUT_WRITE_SUMMARY, true);

  let args: string[];
  try {
    args = buildVerdictArgs(env);
  } catch (error) {
    const msg = (error as Error).message;
    process.stderr.write(`verdict-action: ${msg}\n`);
    writeOutput(outputFile, "verdict", "error");
    writeOutput(outputFile, "regression_detected", "false");
    writeOutput(outputFile, "exit_code", "2");
    return 2;
  }

  const verdictCli = fileURLToPath(new URL("../src/cli/verdict.ts", import.meta.url));
  const result = spawnSync(
    process.execPath,
    ["--experimental-strip-types", "--no-warnings", verdictCli, ...args],
    { encoding: "utf8" },
  );

  const exitCode = result.status ?? 2;

  if (result.stderr) process.stderr.write(result.stderr);

  if (exitCode !== 0 && exitCode !== 1) {
    writeOutput(outputFile, "verdict", "error");
    writeOutput(outputFile, "regression_detected", "false");
    writeOutput(outputFile, "exit_code", String(exitCode));
    if (writeSummary && summaryFile) {
      appendFileSync(
        summaryFile,
        `## HarnessBench verdict\n\n**Status:** ERROR (exit code ${exitCode})\n\n\`\`\`\n${(result.stderr || "verdict CLI failed").trim()}\n\`\`\`\n`,
        "utf8",
      );
    }
    return exitCode;
  }

  let parsed: VerdictPayload;
  try {
    parsed = JSON.parse(result.stdout) as VerdictPayload;
  } catch (error) {
    process.stderr.write(`verdict-action: failed to parse verdict JSON: ${(error as Error).message}\n`);
    writeOutput(outputFile, "verdict", "error");
    writeOutput(outputFile, "regression_detected", "false");
    writeOutput(outputFile, "exit_code", "2");
    return 2;
  }

  const regressionDetected = parsed.comparisons.some(
    (c) => c.baseline === parsed.baseline && c.significant && c.leader === "baseline",
  );
  const verdictStatus = regressionDetected ? "regression" : "pass";

  writeOutput(outputFile, "verdict", verdictStatus);
  writeOutput(outputFile, "regression_detected", String(regressionDetected));
  writeOutput(outputFile, "exit_code", String(exitCode));
  writeOutput(outputFile, "verdict_json", JSON.stringify(parsed));

  const names = new Map(Object.entries(parsed.names ?? {}));
  const markdown = toMarkdown(parsed, names);
  const statusLine = regressionDetected
    ? "**Gate status:** REGRESSION DETECTED (candidate significantly worse than baseline)."
    : "**Gate status:** PASS (no statistically significant regression against baseline).";

  process.stdout.write(`${statusLine}\n\n${markdown}`);

  if (writeSummary && summaryFile) {
    appendFileSync(summaryFile, `${statusLine}\n\n${markdown}\n`, "utf8");
  }

  return exitCode;
}

function invokedDirectly(): boolean {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  process.exit(runVerdictAction(process.env));
}
