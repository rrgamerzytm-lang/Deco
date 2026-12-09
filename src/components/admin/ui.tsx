import type { ReactNode } from "react";
import { FAILED_STAGE, ORDER_STAGES, orderStatusLabel } from "@/lib/catalog";

export const fieldClass =
  "h-10 w-full rounded-lg border border-input bg-background/60 px-3 text-sm text-foreground outline-hidden focus-visible:ring-2 focus-visible:ring-ring";
export const areaClass = `${fieldClass} h-auto min-h-20 py-2`;
export const ORDER_STATUS_OPTIONS = [...ORDER_STAGES, FAILED_STAGE].map((s) => ({ value: s.key, label: s.label }));

export function StatusBadge({ status }: { status: string }) {
  const tone =
    status === "completed"
      ? "border-success/40 bg-success/15 text-success"
      : status === FAILED_STAGE.key
        ? "border-destructive/40 bg-destructive/15 text-destructive"
        : "border-primary/40 bg-primary/15 text-primary-glow";
  return <span className={`inline-flex shrink-0 rounded-full border px-2.5 py-0.5 text-xs font-medium ${tone}`}>{orderStatusLabel(status)}</span>;
}

export function Pill({ children, tone = "muted" }: { children: ReactNode; tone?: "muted" | "ok" | "warn" | "off" }) {
  const cls = {
    muted: "border-border bg-muted/40 text-muted-foreground",
    ok: "border-success/40 bg-success/15 text-success",
    warn: "border-warning/40 bg-warning/15 text-warning",
    off: "border-destructive/40 bg-destructive/15 text-destructive",
  }[tone];
  return <span className={`inline-flex shrink-0 rounded-full border px-2.5 py-0.5 text-xs font-medium ${cls}`}>{children}</span>;
}

export function PanelState({ loading, error, empty, children }: { loading: boolean; error: boolean; empty: string | false; children: ReactNode }) {
  if (loading) return <div className="shimmer h-40 rounded-2xl" aria-label="Loading" />;
  if (error) return <div className="glass rounded-2xl p-8 text-center text-sm text-destructive">This section couldn't be loaded. Please try again.</div>;
  if (empty) return <div className="glass rounded-2xl p-8 text-center text-sm text-muted-foreground">{empty}</div>;
  return <>{children}</>;
}

export function one<T>(v: T | T[] | null | undefined): T | null {
  if (Array.isArray(v)) return v[0] ?? null;
  return v ?? null;
}
