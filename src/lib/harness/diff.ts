import type { ImportedHarness } from "./types.ts";

export type DiffRow = { path: string; values: string[] };

/** Config paths whose values differ across harnesses. Missing paths read as "—". */
export function configDiff(harnesses: Pick<ImportedHarness, "config">[]): DiffRow[] {
  const flat = harnesses.map((harness) => flatten(harness.config ?? {}));
  const paths = [...new Set(flat.flatMap((map) => [...map.keys()]))].sort();
  return paths
    .map((path) => ({ path, values: flat.map((map) => map.get(path) ?? "—") }))
    .filter((row) => new Set(row.values).size > 1);
}

/**
 * One line on what changed from config `a` to config `b`:
 * "loop.retries 0 → 2, tools +run_tests, +solver.use_tools (+3 more)".
 * A whole section only one side has reads as +path or −path. Empty when nothing differs.
 */
export function describeChanges(a: Record<string, unknown>, b: Record<string, unknown>, limit = 6): string {
  const left = flatten(a);
  const right = flatten(b);
  const has = (map: Map<string, string>, prefix: string) =>
    map.has(prefix) || [...map.keys()].some((key) => key.startsWith(`${prefix}.`));
  /** The shortest prefix of `path` that `other` lacks entirely. */
  const topMissing = (path: string, other: Map<string, string>) => {
    const parts = path.split(".");
    for (let i = 1; i <= parts.length; i++) {
      const prefix = parts.slice(0, i).join(".");
      if (!has(other, prefix)) return prefix;
    }
    return path;
  };

  const leaves = (map: Map<string, string>, prefix: string) => [...map.keys()].filter((key) => key.startsWith(`${prefix}.`)).length;

  const out: string[] = [];
  const seen = new Set<string>();
  const push = (key: string, text: string) => {
    if (seen.has(key)) return;
    seen.add(key);
    out.push(text);
  };
  for (const path of [...new Set([...left.keys(), ...right.keys()])].sort()) {
    const before = left.get(path);
    const after = right.get(path);
    if (before === after) continue;
    if (before === undefined) {
      const prefix = topMissing(path, left);
      const leaf = prefix === path || leaves(right, prefix) === 1;
      push(`+${prefix}`, leaf ? `${path} — → ${short(after!)}` : `+${prefix}`);
    } else if (after === undefined) {
      const prefix = topMissing(path, right);
      const leaf = prefix === path || leaves(left, prefix) === 1;
      push(`-${prefix}`, leaf ? `${path} ${short(before)} → —` : `−${prefix}`);
    } else {
      push(path, `${path} ${listChange(before, after) ?? `${short(before)} → ${short(after)}`}`);
    }
  }
  const more = out.length > limit ? ` (+${out.length - limit} more)` : "";
  return out.length ? `${out.slice(0, limit).join(", ")}${more}` : "";
}

/** Lists of plain values read as what was added and removed: "+run_tests −shell". */
function listChange(before: string, after: string): string | null {
  const read = (value: string): string[] | null => {
    try {
      const parsed: unknown = JSON.parse(value);
      return Array.isArray(parsed) && parsed.every((item) => item === null || typeof item !== "object") ? parsed.map(String) : null;
    } catch {
      return null;
    }
  };
  const a = read(before);
  const b = read(after);
  if (!a || !b) return null;
  const parts = [...b.filter((item) => !a.includes(item)).map((item) => `+${item}`), ...a.filter((item) => !b.includes(item)).map((item) => `−${item}`)];
  return parts.length ? parts.join(" ") : "reordered";
}

/** Plain strings lose their quotes. Long values are cut so one config blob cannot swamp the line. */
function short(value: string, max = 40): string {
  const plain = /^"[^"]*"$/.test(value) ? value.slice(1, -1) : value;
  return plain.length > max ? `${plain.slice(0, max - 1)}…` : plain;
}

function flatten(value: unknown, prefix = "", out = new Map<string, string>()): Map<string, string> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const entries = Object.entries(value as Record<string, unknown>);
    if (!entries.length && prefix) out.set(prefix, "{}");
    for (const [key, child] of entries) flatten(child, prefix ? `${prefix}.${key}` : key, out);
    return out;
  }
  if (prefix) out.set(prefix, JSON.stringify(value) ?? "null");
  return out;
}
