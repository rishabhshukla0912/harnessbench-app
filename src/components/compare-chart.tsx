import { useEffect, useState, type ReactNode } from "react";

type Row = { name: string; success: number; cost: number; successError?: [number, number] };

/** `cost: false` drops the cost chart, for runs that never reported cost. */
export function CompareCharts({ rows, cost = true }: { rows: Row[]; cost?: boolean }) {
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  if (!ready || rows.length === 0) {
    return <div className="h-64 rounded-lg bg-raised" />;
  }
  return <Charts rows={rows} cost={cost} />;
}

function Charts({ rows, cost }: { rows: Row[]; cost: boolean }) {
  const [lib, setLib] = useState<typeof import("recharts") | null>(null);
  useEffect(() => {
    let live = true;
    void import("recharts").then((mod) => {
      if (live) setLib(mod);
    });
    return () => {
      live = false;
    };
  }, []);
  if (!lib) return <div className="h-64 rounded-lg bg-raised" />;
  const { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, ErrorBar } = lib;
  const showRange = rows.some(
    (row) => row.successError && (row.successError[0] > 0 || row.successError[1] > 0),
  );
  return (
    <div className={cost ? "grid gap-4 lg:grid-cols-2" : "grid gap-4"}>
      <ChartCard title="Task success">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={rows} margin={{ top: 8, right: 8, left: 0, bottom: 8 }}>
            <XAxis
              dataKey="name"
              tick={{ fill: "var(--color-muted)", fontSize: 12 }}
              interval={0}
            />
            <YAxis
              domain={[0, 100]}
              tick={{ fill: "var(--color-faint)", fontSize: 12 }}
              unit="%"
              width={40}
            />
            <Tooltip
              cursor={{ fill: "var(--color-raised)" }}
              contentStyle={{
                background: "var(--color-surface)",
                border: "1px solid var(--color-line)",
                borderRadius: 8,
                color: "var(--color-fg)",
              }}
              formatter={(value) => [`${value}%`, "Success"]}
            />
            <Bar dataKey="success" fill="var(--color-brass)" radius={[4, 4, 0, 0]}>
              {showRange ? (
                <ErrorBar dataKey="successError" width={6} stroke="var(--color-fg)" />
              ) : null}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </ChartCard>
      {cost ? (
        <ChartCard title="Cost per attempt">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={rows} margin={{ top: 8, right: 8, left: 0, bottom: 8 }}>
              <XAxis
                dataKey="name"
                tick={{ fill: "var(--color-muted)", fontSize: 12 }}
                interval={0}
              />
              <YAxis tick={{ fill: "var(--color-faint)", fontSize: 12 }} width={40} />
              <Tooltip
                cursor={{ fill: "var(--color-raised)" }}
                contentStyle={{
                  background: "var(--color-surface)",
                  border: "1px solid var(--color-line)",
                  borderRadius: 8,
                  color: "var(--color-fg)",
                }}
                formatter={(value) => [`$${Number(value).toFixed(2)}`, "Average"]}
              />
              <Bar dataKey="cost" fill="var(--color-pass)" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </ChartCard>
      ) : null}
    </div>
  );
}

function ChartCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="rounded-lg bg-bg p-3 shadow-ring">
      <p className="mb-2 text-sm text-muted">{title}</p>
      <div className="h-56">{children}</div>
    </div>
  );
}
