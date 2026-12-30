#!/usr/bin/env -S node --experimental-strip-types --no-warnings
/**
 * harnessbench-record: run a task file against two or more OpenAI-compatible endpoints and write
 * a HarnessBench runs file. Ported from keel's CLI (`keel run`, PR 1).
 *
 *   node --experimental-strip-types src/cli/record.ts spec.json --trials 3 --out runs.json
 *
 * Runs on your machine, so local servers work (Ollama, vLLM, llama.cpp, LM Studio). The web app
 * never calls a model and has no endpoint proxy. The output is checked with the importer before
 * it is written, so a file this command writes always imports.
 *
 * Exit codes: 0 written; 1 written, but some runs never reached their endpoint; 2 bad arguments,
 * spec or output.
 */
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { BROWSER_STORAGE_CHARS, parseRunsFile, storedChars } from "../lib/harness/ingest.ts";
import { chatCompletion, DEFAULT_TIMEOUT_MS } from "../lib/record/chat.ts";
import { endpointFailures, parseRecordSpec, record, type CompleteFn, type RecordHarness } from "../lib/record/record.ts";

const USAGE = `Usage: harnessbench-record <spec.json> [options]

Runs every task in the spec on every harness and writes a runs file.

Options:
  -k, --trials <n>        attempts per task and harness, 1 to 50 (default 3)
  --concurrency <n>       runs in flight at once, 1 to 32 (default 4)
  --timeout <sec>         per-request timeout in seconds (default ${DEFAULT_TIMEOUT_MS / 1000})
  --task <id>             only this task; repeat for more
  --out <file>            write here instead of stdout
  -q, --quiet             no progress lines on stderr
  -h, --help              show this help

API keys come from the environment: each harness's "apiKeyEnv", else HARNESSBENCH_API_KEY,
else OPENAI_API_KEY for https://api.openai.com only. A key goes only over https or to localhost.
Local servers usually need none. Keys are never written to the file.
See examples/record-spec.json for the spec format.
`;

function fail(message: string): never {
  process.stderr.write(`harnessbench-record: ${message}\n`);
  process.exit(2);
}

function int(flag: string, value: string | undefined, min: number, max: number): number {
  const parsed = Number(value);
  if (value === undefined || !Number.isInteger(parsed) || parsed < min || parsed > max) {
    fail(`${flag} needs a whole number from ${min} to ${max}`);
  }
  return parsed;
}

export type RecordArgs = {
  file: string;
  trials: number;
  concurrency: number;
  timeoutMs: number;
  tasks: string[];
  out?: string;
  quiet: boolean;
};

export function parseArgs(argv: string[]): RecordArgs {
  const args: RecordArgs = { file: "", trials: 3, concurrency: 4, timeoutMs: DEFAULT_TIMEOUT_MS, tasks: [], quiet: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => argv[++i];
    switch (arg) {
      case "-h":
      case "--help":
        process.stdout.write(USAGE);
        process.exit(0);
      // eslint-disable-next-line no-fallthrough
      case "-k":
      case "--trials":
        args.trials = int(arg, value(), 1, 50);
        break;
      case "--concurrency":
        args.concurrency = int(arg, value(), 1, 32);
        break;
      case "--timeout":
        args.timeoutMs = int(arg, value(), 1, 3600) * 1000;
        break;
      case "--task":
        args.tasks.push(value() ?? fail("--task needs an id"));
        break;
      case "--out":
        args.out = value() ?? fail("--out needs a file");
        break;
      case "-q":
      case "--quiet":
        args.quiet = true;
        break;
      default:
        if (arg.startsWith("-")) fail(`unknown option ${arg}\n\n${USAGE}`);
        if (args.file) fail(`give one spec file\n\n${USAGE}`);
        args.file = arg;
    }
  }
  if (!args.file) fail(`give a spec file\n\n${USAGE}`);
  return args;
}

/** The endpoint's URL, or null when it does not parse (the request then fails with its own message). */
function endpointUrl(endpoint: string): URL | null {
  try {
    return new URL(endpoint);
  } catch {
    return null;
  }
}

/** localhost, 127.x.x.x, ::1 and *.localhost: traffic that never leaves the machine. */
export function isLoopback(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return host === "localhost" || host.endsWith(".localhost") || host === "::1" || /^127(\.\d{1,3}){3}$/.test(host);
}

/** OPENAI_API_KEY is an OpenAI key: it only goes to OpenAI's own API. */
export function isOpenAiHost(endpoint: string): boolean {
  const url = endpointUrl(endpoint);
  return url?.protocol === "https:" && url.hostname.toLowerCase() === "api.openai.com";
}

/**
 * The key a harness sends: its own "apiKeyEnv", else HARNESSBENCH_API_KEY, else OPENAI_API_KEY,
 * but OPENAI_API_KEY only when the endpoint is https://api.openai.com. A spec that points at
 * another server never receives your OpenAI key by accident.
 */
export function apiKeyFor(harness: RecordHarness, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (harness.apiKeyEnv) return env[harness.apiKeyEnv] || undefined;
  if (env.HARNESSBENCH_API_KEY) return env.HARNESSBENCH_API_KEY;
  if (env.OPENAI_API_KEY && isOpenAiHost(harness.endpoint)) return env.OPENAI_API_KEY;
  return undefined;
}

/**
 * Why a harness's key must not be sent, or null when it may: a key over plain http can be read on
 * the way, so it only goes over https or to a server on this machine.
 */
export function keyProblem(harness: RecordHarness, env: NodeJS.ProcessEnv = process.env): string | null {
  if (!apiKeyFor(harness, env)) return null;
  const url = endpointUrl(harness.endpoint);
  if (!url || url.protocol !== "http:" || isLoopback(url.hostname)) return null;
  return `harness "${harness.id}" would send an API key over plain http to ${url.host}. Use an https endpoint, or a server on localhost.`;
}

async function main(argv: string[]) {
  const args = parseArgs(argv);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(args.file, "utf8"));
  } catch (error) {
    fail(`${args.file}: ${(error as Error).message}`);
  }
  const parsed = parseRecordSpec(raw);
  if ("error" in parsed) fail(parsed.error);
  const spec = parsed.spec;
  if (args.tasks.length) {
    const unknown = args.tasks.filter((id) => !spec.tasks.some((task) => task.id === id));
    if (unknown.length) fail(`no task with id ${unknown.map((id) => `"${id}"`).join(", ")}`);
    spec.tasks = spec.tasks.filter((task) => args.tasks.includes(task.id));
  }
  for (const harness of spec.harnesses) {
    const problem = keyProblem(harness);
    if (problem) fail(problem);
    if (harness.apiKeyEnv && !process.env[harness.apiKeyEnv]) {
      process.stderr.write(`note: ${harness.apiKeyEnv} is not set; calling ${harness.id} without a key\n`);
    } else if (!apiKeyFor(harness) && process.env.OPENAI_API_KEY) {
      process.stderr.write(
        `note: OPENAI_API_KEY only goes to https://api.openai.com; calling ${harness.id} without a key. Set "apiKeyEnv" on it to send one.\n`,
      );
    }
  }
  const complete =
    (harness: RecordHarness): CompleteFn =>
    ({ messages, tools }) =>
      chatCompletion(
        { baseUrl: harness.endpoint, apiKey: apiKeyFor(harness), model: harness.model, temperature: harness.temperature, messages, tools },
        { timeoutMs: args.timeoutMs, maxTokens: harness.maxTokens },
      );
  const runs = await record(spec, {
    trials: args.trials,
    concurrency: args.concurrency,
    complete,
    onRun: (run, done, total) => {
      if (args.quiet) return;
      const error = run.events.find((event) => event.type === "error" && event.errorKind === "unavailable");
      const status = error ? `error: ${error.error}` : run.outcome?.answer !== undefined ? "answered" : "no answer";
      process.stderr.write(`[${done}/${total}] ${run.harness} ${run.task} #${run.trial}: ${status}\n`);
    },
  });
  const check = parseRunsFile(runs, undefined, { maxChars: Infinity });
  if ("error" in check) fail(`the recorded file does not import: ${check.error}`);
  const size = storedChars(check.experiment);
  if (size > BROWSER_STORAGE_CHARS) {
    process.stderr.write(
      `note: this file is ${(size / 1_000_000).toFixed(1)} MB after import, over the web app's ${BROWSER_STORAGE_CHARS / 1_000_000} MB limit. The command-line tools read it; the app's Import JSON will refuse it.\n`,
    );
  }
  const body = `${JSON.stringify(runs, null, 2)}\n`;
  if (args.out) writeFileSync(args.out, body);
  else process.stdout.write(body);
  if (!args.quiet && args.out) process.stderr.write(`wrote ${args.out} (${runs.runs.length} runs)\n`);
  const broken = endpointFailures(runs.runs);
  for (const entry of broken) {
    process.stderr.write(
      `warning: ${entry.failed} of ${entry.total} runs on harness "${entry.harness}" never got an answer from its endpoint (first error: ${entry.firstError}). ` +
        `Those runs count as failures in the verdict, so fix the endpoint and record again before comparing.\n`,
    );
  }
  // exitCode, not exit(): a large file may still be flushing to stdout.
  if (broken.length) process.exitCode = 1;
}

const invoked = process.argv[1] ? realpathSync(process.argv[1]) : "";
if (invoked === realpathSync(fileURLToPath(import.meta.url))) await main(process.argv.slice(2));
