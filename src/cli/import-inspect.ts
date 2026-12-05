#!/usr/bin/env -S node --experimental-strip-types --no-warnings
/**
 * harnessbench-import-inspect: Inspect AI eval logs in, one HarnessBench runs file out.
 *
 *   node --experimental-strip-types src/cli/import-inspect.ts base.eval candidate.eval [options]
 *
 * One log per harness. Reads `.json` logs and `.eval` logs (a zip of JSON entries, stored,
 * deflate or zstd). zstd needs Node 22.15 or later. The output is checked with the same parser
 * the app uses before it is written, so a file that this command writes always imports.
 *
 * Exit codes: 0 written; 2 bad arguments or input.
 */
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { importInspectLogs, type InspectImportOptions } from "../lib/harness/inspect-import.ts";
import { BROWSER_STORAGE_CHARS, parseRunsFile, storedChars } from "../lib/harness/ingest.ts";

const USAGE = `Usage: harnessbench-import-inspect <log> <log> [...] [options]

One Inspect log (.json or .eval) per harness. The first log is the baseline.

Options:
  --scorer <name>          scorer that decides pass or fail (default: the first one on the first sample)
  --pass-threshold <x>     numeric scores at or above x pass (default 1)
  --name <text>            experiment name
  --harness-name <text>    display name for the next log; repeat once per log, in order
  --out <file>             write here instead of stdout
  -h, --help               show this help
`;

function fail(message: string): never {
  process.stderr.write(`harnessbench-import-inspect: ${message}\n`);
  process.exit(2);
}

/** Entries of a zip archive by name; a name written twice resolves to its last entry, as Inspect's reader does. */
export function readZip(buffer: Buffer): Map<string, Buffer> {
  const EOCD = 0x06054b50;
  let end = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i--) {
    if (buffer.readUInt32LE(i) === EOCD) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error("not a zip archive (no end of central directory)");
  let count = buffer.readUInt16LE(end + 10);
  let offset = buffer.readUInt32LE(end + 16);
  // zip64: the real values live in the zip64 end record.
  if (count === 0xffff || offset === 0xffffffff) {
    const locator = end - 20;
    if (locator >= 0 && buffer.readUInt32LE(locator) === 0x07064b50) {
      const record = Number(buffer.readBigUInt64LE(locator + 8));
      count = Number(buffer.readBigUInt64LE(record + 32));
      offset = Number(buffer.readBigUInt64LE(record + 48));
    }
  }
  const entries = new Map<string, Buffer>();
  for (let n = 0; n < count; n++) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error("bad central directory entry");
    const method = buffer.readUInt16LE(offset + 10);
    let compressed = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    let local = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString("utf8", offset + 46, offset + 46 + nameLength);
    // zip64 extra field (id 1): uncompressed, compressed, local offset, in that order, only where the 32-bit field is full.
    let extra = offset + 46 + nameLength;
    const extraEnd = extra + extraLength;
    while (extra + 4 <= extraEnd) {
      const id = buffer.readUInt16LE(extra);
      const size = buffer.readUInt16LE(extra + 2);
      if (id === 1) {
        let at = extra + 4;
        if (buffer.readUInt32LE(offset + 24) === 0xffffffff) at += 8;
        if (compressed === 0xffffffff) {
          compressed = Number(buffer.readBigUInt64LE(at));
          at += 8;
        }
        if (local === 0xffffffff) local = Number(buffer.readBigUInt64LE(at));
      }
      extra += 4 + size;
    }
    offset = extraEnd + commentLength;

    if (buffer.readUInt32LE(local) !== 0x04034b50) throw new Error(`bad local header for ${name}`);
    const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    const data = buffer.subarray(start, start + compressed);
    let content: Buffer;
    if (method === 0) content = Buffer.from(data);
    else if (method === 8) content = zlib.inflateRawSync(data);
    else if (method === 93) {
      const zstd = (zlib as unknown as { zstdDecompressSync?: (b: Buffer) => Buffer }).zstdDecompressSync;
      if (!zstd) throw new Error("this .eval log is zstd-compressed and needs Node 22.15 or later (or convert it: inspect log convert --to json)");
      content = zstd(data);
    } else throw new Error(`unsupported zip compression method ${method} for ${name}`);
    entries.set(name, content);
  }
  return entries;
}

/** An Inspect log as one object: header fields plus `samples`, from a .json or .eval file. */
export function readInspectLog(path: string): unknown {
  const buffer = readFileSync(path);
  if (buffer.readUInt32LE(0) === 0x04034b50) {
    const entries = readZip(buffer);
    const headerEntry = entries.get("header.json") ?? entries.get("_journal/start.json");
    if (!headerEntry) throw new Error("no header.json in this .eval log");
    const header = JSON.parse(headerEntry.toString("utf8")) as Record<string, unknown>;
    const samples: unknown[] = [];
    for (const [name, content] of entries) {
      if (/^samples\/.*_epoch_\d+\.json$/.test(name)) samples.push(JSON.parse(content.toString("utf8")));
    }
    return { ...header, samples };
  }
  return JSON.parse(buffer.toString("utf8"));
}

function main(argv: string[]): void {
  const files: string[] = [];
  const options: InspectImportOptions = {};
  const harnessNames: string[] = [];
  let out: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined) fail(`${arg} needs a value`);
      return v;
    };
    switch (arg) {
      case "-h":
      case "--help":
        process.stdout.write(USAGE);
        process.exit(0);
        break;
      case "--scorer":
        options.scorer = value();
        break;
      case "--pass-threshold": {
        const v = Number(value());
        if (!Number.isFinite(v)) fail("--pass-threshold needs a number");
        options.passThreshold = v;
        break;
      }
      case "--name":
        options.name = value();
        break;
      case "--harness-name":
        harnessNames.push(value());
        break;
      case "--out":
        out = value();
        break;
      default:
        if (arg.startsWith("-")) fail(`unknown option ${arg}\n\n${USAGE}`);
        files.push(arg);
    }
  }
  if (files.length < 2) fail(`give at least two logs\n\n${USAGE}`);
  if (harnessNames.length) options.harnessNames = harnessNames;
  const logs = files.map((file) => {
    try {
      return readInspectLog(file);
    } catch (error) {
      fail(`${file}: ${(error as Error).message}`);
    }
  });
  const result = importInspectLogs(logs, options);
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

const invoked = process.argv[1] ? realpathSync(process.argv[1]) : "";
if (invoked === realpathSync(fileURLToPath(import.meta.url))) main(process.argv.slice(2));
