import { useMemo, useState } from "react";
import { cn } from "@/lib/cn";
import type { TraceEvent } from "@/lib/harness/types";

const PAD = ["pl-0", "pl-4", "pl-8", "pl-12"] as const;

export function TraceView({
  events,
  evidenceIds,
  activeId,
  onActive,
}: {
  events: TraceEvent[];
  evidenceIds: string[];
  activeId?: string | null;
  onActive?: (id: string) => void;
}) {
  const [openId, setOpenId] = useState<string | null>(activeId ?? null);
  const depth = useMemo(() => {
    const byId = new Map(events.map((event) => [event.id, event]));
    const map = new Map<string, number>();
    for (const event of events) {
      let level = 0;
      let parent = event.parentId;
      const guard = new Set<string>();
      while (parent && !guard.has(parent)) {
        guard.add(parent);
        level += 1;
        parent = byId.get(parent)?.parentId ?? null;
      }
      map.set(event.id, level);
    }
    return map;
  }, [events]);

  return (
    <ol className="flex flex-col gap-1">
      {events.map((event) => {
        const evidence = evidenceIds.includes(event.id);
        const open = openId === event.id;
        return (
          <li key={event.id}>
            <button
              type="button"
              onClick={() => {
                setOpenId(open ? null : event.id);
                onActive?.(event.id);
              }}
              className={cn(
                "flex w-full flex-col gap-1 rounded-md px-3 py-2 text-left",
                PAD[Math.min(depth.get(event.id) ?? 0, 3)],
                evidence || activeId === event.id ? "bg-raised shadow-ring" : "hover:bg-raised",
              )}
            >
              <span className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-xs text-faint tabular-nums">{formatClock(event.timestampMs)}</span>
                <span className="font-mono text-xs tracking-wide text-brass uppercase">{event.type.replaceAll("_", " ")}</span>
                {evidence ? <span className="font-mono text-xs text-fail">evidence</span> : null}
              </span>
              <span className="text-sm">{event.title}</span>
            </button>
            {open ? (
              <dl className={cn("mb-2 grid gap-1 px-3 font-mono text-xs text-muted", PAD[Math.min(depth.get(event.id) ?? 0, 3)])}>
                {Object.entries(event.payload).map(([key, value]) => (
                  <div key={key} className="grid grid-cols-[8rem_1fr] gap-2">
                    <dt className="text-faint">{key}</dt>
                    <dd className="break-words text-fg">{String(value)}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

function formatClock(ms: number): string {
  const seconds = ms / 1000;
  return `${seconds.toFixed(1)}s`;
}
