import type { ImportedHarness } from "./types.ts";

export type DiffRow = {
  path: string;
  values: string[];
  /** True when some harness does not set this path. Its cell reads NOT_SET: unknown, not a change. */
  partial: boolean;
};

/** The cell for a path a harness's config leaves out. */
export const NOT_SET = "not set";

/**
 * Config paths whose values differ across harnesses. Paths every harness sets come first; paths
 * that some harness leaves out come after them, marked `partial`, because a missing value may
 * only mean the recorder did not know it.
 */
export function configDiff(harnesses: Pick<ImportedHarness, "config">[]): DiffRow[] {
  const flat = harnesses.map((harness) => flatten(harness.config ?? {}));
  const paths = [...new Set(flat.flatMap((map) => [...map.keys()]))].sort();
  const rows = paths
    .map((path) => {
      const partial = flat.some((map) => !map.has(path));
      return { path, values: flat.map((map) => map.get(path) ?? NOT_SET), partial };
    })
    .filter((row) => new Set(row.values).size > 1);
  return [...rows.filter((row) => !row.partial), ...rows.filter((row) => row.partial)];
}

/**
 * One line on what changed from config `a` to config `b`. Values both sides set come first:
 * "loop.retries 0 → 2, tools +run_tests (+3 more)". Then what only one side sets, apart from the
 * changes, since a missing value can mean the recorder did not know it:
 * "; only in the candidate: solver.use_tools; only in the baseline: limits (+2 more)".
 * A whole section one side lacks is named once by its top path. Empty when nothing differs.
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

  const changed: string[] = [];
  const onlyRight = new Set<string>();
  const onlyLeft = new Set<string>();
  for (const path of [...new Set([...left.keys(), ...right.keys()])].sort()) {
    const before = left.get(path);
    const after = right.get(path);
    if (before === after) continue;
    if (before === undefined) onlyRight.add(topMissing(path, left));
    else if (after === undefined) onlyLeft.add(topMissing(path, right));
    else changed.push(`${path} ${listChange(before, after) ?? `${short(before)} → ${short(after)}`}`);
  }
  const list = (items: string[], max: number) =>
    `${items.slice(0, max).join(", ")}${items.length > max ? ` (+${items.length - max} more)` : ""}`;
  const parts: string[] = [];
  if (changed.length) parts.push(list(changed, limit));
  if (onlyRight.size) parts.push(`only in the candidate: ${list([...onlyRight], 3)}`);
  if (onlyLeft.size) parts.push(`only in the baseline: ${list([...onlyLeft], 3)}`);
  return parts.join("; ");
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
