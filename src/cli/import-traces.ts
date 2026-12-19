#!/usr/bin/env -S node --experimental-strip-types --no-warnings
/**
 * Convert CauseKeel v1, Langfuse, or OpenTelemetry (OTLP/JSON) trace exports into
 * a validated HarnessBench runs v1 file (schema/runs.schema.json).
 *
 *   npm run import:traces -- --format causekeel --baseline base.json --candidate cand.json --out runs.json
 *   npm run import:traces -- base.json cand.json --out runs.json
 */

import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { BROWSER_STORAGE_CHARS, parseRunsFile, storedChars } from "../lib/harness/ingest.ts";
import {
  importTraces,
  type TraceFormat,
  type TraceImportOptions,
} from "../lib/harness/trace-importers/index.ts";

const USAGE = `Usage: import-traces [options] <file1> [file2 ...]

Converts CauseKeel v1, Langfuse, or OpenTelemetry OTLP/JSON exports into a
HarnessBench runs v1 file validated against schema/runs.schema.json.

Inputs:
  Provide --baseline and --candidate, or two or more positional files (one per
  harness), or a single combined export containing traces from two or more
  harness variants.

Options:
  --format <fmt>             causekeel | langfuse | otel | auto (default auto)
  --baseline <file>          baseline trace export file
  --candidate <file>         candidate trace export file (repeatable)
  --baseline-name <name>     display name for the baseline harness
  --candidate-name <name>    display name for the candidate harness (repeatable)
  --harness-name <name>      display name per positional file, in order (repeatable)
  --name <title>             experiment name
  --note <text>              experiment note
  --track <track>            general_agent | coding_agent (default general_agent)
  --scorer <name>            scorer name to use for pass/fail checks
  --pass-threshold <n>       numeric pass threshold (default 1)
  --out <file>               write runs JSON to file (default stdout)
  -h, --help                 show this help
`;

function fail(message: string): never {
  process.stderr.write(`import-traces: ${message}\n`);
  process.exit(1);
}

function readJson(path: string): unknown {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    fail(`${path}: ${(error as Error).message}`);
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    fail(`${path}: not valid JSON: ${(error as Error).message}`);
  }
}

export function main(argv: string[]): void {
  const options: TraceImportOptions = { format: "auto" };
  let baselineFile: string | undefined;
  let baselineName: string | undefined;
  const candidateFiles: string[] = [];
  const candidateNames: string[] = [];
  const positionalFiles: string[] = [];
  const harnessNames: string[] = [];
  let out: string | undefined;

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
        process.exit(0);
        break;
      case "--format": {
        const fmt = value();
        if (fmt !== "causekeel" && fmt !== "langfuse" && fmt !== "otel" && fmt !== "auto") {
          fail(`--format must be causekeel, langfuse, otel, or auto (got "${fmt}")`);
        }
        options.format = fmt as TraceFormat | "auto";
        break;
      }
      case "--baseline":
        baselineFile = value();
        break;
      case "--candidate":
        candidateFiles.push(value());
        break;
      case "--baseline-name":
        baselineName = value();
        break;
      case "--candidate-name":
        candidateNames.push(value());
        break;
      case "--harness-name":
        harnessNames.push(value());
        break;
      case "--name":
        options.name = value();
        break;
      case "--note":
        options.note = value();
        break;
      case "--track": {
        const track = value();
        if (track !== "general_agent" && track !== "coding_agent") {
          fail(`--track must be general_agent or coding_agent (got "${track}")`);
        }
        options.track = track;
        break;
      }
      case "--scorer":
        options.scorer = value();
        break;
      case "--pass-threshold": {
        const n = Number(value());
        if (!Number.isFinite(n)) fail("--pass-threshold needs a number");
        options.passThreshold = n;
        break;
      }
      case "--out":
        out = value();
        break;
      default:
        if (arg.startsWith("-")) fail(`unknown option ${arg}\n\n${USAGE}`);
        positionalFiles.push(arg);
    }
  }

  const files: string[] = [];
  const names: string[] = [];
  if (baselineFile || candidateFiles.length > 0) {
    if (!baselineFile || candidateFiles.length === 0) {
      fail("provide both --baseline and at least one --candidate file");
    }
    files.push(baselineFile, ...candidateFiles);
    if (baselineName || candidateNames.length > 0) {
      names.push(baselineName ?? "baseline");
      for (let i = 0; i < candidateFiles.length; i++) {
        names.push(candidateNames[i] ?? (candidateFiles.length === 1 ? "candidate" : `candidate-${i + 1}`));
      }
    }
  } else {
    files.push(...positionalFiles);
    names.push(...harnessNames);
  }

  if (files.length === 0) fail(`give at least one trace export file\n\n${USAGE}`);
  if (names.length > 0) options.harnessNames = names;

  const parsedInputs = files.map(readJson);
  const result = importTraces(parsedInputs, options);
  if ("error" in result) fail(result.error);

  const check = parseRunsFile(result.runs, undefined, { maxChars: Infinity });
  if ("error" in check) fail(`the converted file does not import: ${check.error}`);

  const size = storedChars(check.experiment);
  if (size > BROWSER_STORAGE_CHARS) {
    process.stderr.write(
      `note: this file is ${(size / 1_000_000).toFixed(1)} MB after import, over the web app's ${BROWSER_STORAGE_CHARS / 1_000_000} MB limit. The command-line tools read it; the app's Import JSON will refuse it.\n`,
    );
  }
  for (const line of result.dropped) process.stderr.write(`note: ${line}\n`);

  const body = `${JSON.stringify(result.runs, null, 2)}\n`;
  if (out) writeFileSync(out, body);
  else process.stdout.write(body);
}

function invokedDirectly(): boolean {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (invokedDirectly()) main(process.argv.slice(2));
