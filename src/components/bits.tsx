import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
import type { AdapterType } from "@/lib/harness/types";
import { ADAPTER_LABEL } from "@/lib/harness/catalog";

export function PageHeader({
  kicker,
  title,
  lede,
  action,
}: {
  kicker: string;
  title: string;
  lede?: string;
  action?: ReactNode;
}) {
  return (
    <header className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
      <div className="max-w-3xl">
        <p className="font-mono text-xs tracking-widest text-brass uppercase">{kicker}</p>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight md:text-4xl">{title}</h1>
        {lede ? <p className="mt-3 text-base text-muted">{lede}</p> : null}
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </header>
  );
}

export function Panel({ children, className }: { children: ReactNode; className?: string }) {
  return <section className={cn("rounded-lg bg-surface p-4 shadow-ring md:p-5", className)}>{children}</section>;
}

export function Button({
  children,
  variant = "primary",
  className,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "quiet" | "ghost" }) {
  return (
    <button
      className={cn(
        "inline-flex h-11 items-center justify-center gap-2 rounded-md px-4 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50",
        variant === "primary" && "bg-brass text-brass-ink hover:bg-brass/90",
        variant === "quiet" && "bg-raised text-fg shadow-ring hover:bg-raised/80",
        variant === "ghost" && "text-fg hover:bg-raised",
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}

export function Pill({
  children,
  tone = "neutral",
}: {
  children: ReactNode;
  tone?: "neutral" | "pass" | "fail" | "brass";
}) {
  return (
    <span
      className={cn(
        "inline-flex h-7 items-center rounded-md px-2 font-mono text-xs tracking-wide uppercase",
        tone === "neutral" && "bg-raised text-muted",
        tone === "pass" && "bg-pass/15 text-pass",
        tone === "fail" && "bg-fail/15 text-fail",
        tone === "brass" && "bg-brass/15 text-brass",
      )}
    >
      {children}
    </span>
  );
}

export function AdapterPill({ adapter }: { adapter: AdapterType }) {
  return <Pill>{ADAPTER_LABEL[adapter]}</Pill>;
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="block">
      <span className="mb-1 block text-sm text-muted">{label}</span>
      {children}
      {hint ? <span className="mt-1 block text-xs text-faint">{hint}</span> : null}
    </label>
  );
}

// No outline-none here: in Tailwind v4 that utility beats the global :focus-visible ring in
// styles.css, which left every form field without a visible keyboard focus.
export const controlClass =
  "h-11 w-full rounded-md border border-field-line bg-bg px-3 text-sm text-fg focus-visible:border-brass";

export function Metric({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <div className="rounded-lg bg-surface p-4 shadow-ring">
      <p className="text-sm text-muted">{label}</p>
      <p className="mt-2 font-mono text-2xl font-medium tabular-nums tracking-tight">{value}</p>
      {detail ? <p className="mt-1 text-xs text-faint">{detail}</p> : null}
    </div>
  );
}
