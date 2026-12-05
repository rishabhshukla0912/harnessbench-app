import { Link, useRouterState } from "@tanstack/react-router";
import { FlaskConical, Gauge, Layers3, ListChecks, SlidersHorizontal } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
import { useBench } from "@/lib/harness/store";

const NAV = [
  { to: "/", label: "Overview", short: "Overview", icon: Gauge, exact: true },
  { to: "/configs", label: "Harnesses", short: "Harnesses", icon: SlidersHorizontal, exact: false },
  { to: "/benchmarks", label: "Suites", short: "Suites", icon: ListChecks, exact: false },
  { to: "/experiments", label: "Experiments", short: "Runs", icon: Layers3, exact: false },
  { to: "/lab", label: "Failure lab", short: "Lab", icon: FlaskConical, exact: false },
] as const;

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const reset = useBench((state) => state.reset);

  return (
    <div className="min-h-dvh bg-bg text-fg">
      <aside className="fixed inset-y-0 left-0 z-20 hidden w-60 flex-col border-r border-line bg-surface px-4 py-5 md:flex">
        <Brand />
        <nav className="mt-8 flex flex-1 flex-col gap-1" aria-label="Main">
          {NAV.map((item) => (
            <NavLink key={item.to} item={item} pathname={pathname} />
          ))}
        </nav>
        <button
          type="button"
          onClick={reset}
          className="h-11 rounded-md px-3 text-left text-sm text-muted hover:bg-raised hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brass/60"
        >
          Reset workspace
        </button>
      </aside>
      <div className="min-w-0 md:pl-60">
        <header className="sticky top-0 z-10 border-b border-line bg-bg/95 backdrop-blur md:hidden">
          <div className="flex items-center justify-between px-4 py-3">
            <Brand compact />
          </div>
          <nav className="grid grid-cols-3 gap-1 px-3 pb-3" aria-label="Main">
            {NAV.map((item) => (
              <NavLink key={item.to} item={item} pathname={pathname} compact />
            ))}
          </nav>
        </header>
        <main className="mx-auto w-full max-w-6xl px-4 py-6 md:px-8 md:py-10">{children}</main>
      </div>
    </div>
  );
}

function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <Link to="/" className="flex items-center gap-3 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brass/60">
      <span className="grid size-9 place-items-center rounded-md bg-brass font-mono text-xs font-medium text-brass-ink">
        HB
      </span>
      {compact ? (
        <span className="text-sm font-semibold tracking-tight">HarnessBench</span>
      ) : (
        <span>
          <span className="block text-sm font-semibold tracking-tight">HarnessBench</span>
          <span className="block font-mono text-xs text-faint">Agent harness lab</span>
        </span>
      )}
    </Link>
  );
}

function NavLink({
  item,
  pathname,
  compact = false,
}: {
  item: (typeof NAV)[number];
  pathname: string;
  compact?: boolean;
}) {
  const active = item.exact ? pathname === item.to : pathname === item.to || pathname.startsWith(`${item.to}/`);
  const Icon = item.icon;
  return (
    <Link
      to={item.to}
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex h-11 items-center gap-2 rounded-md px-3 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brass/60",
        active ? "bg-raised text-fg" : "text-muted hover:bg-raised hover:text-fg",
        compact && "justify-center px-2",
      )}
    >
      <Icon className="size-4 shrink-0" aria-hidden />
      {compact ? item.short : item.label}
    </Link>
  );
}
