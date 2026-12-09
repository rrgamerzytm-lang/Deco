import { Check, X } from "lucide-react";
import { FAILED_STAGE, ORDER_STAGES } from "@/lib/catalog";

/** The six visual order stages; a failed order shows where it stopped plus Failed / Refunded. */
export function StatusTimeline({ status }: { status: string }) {
  const failed = status === FAILED_STAGE.key;
  const current = ORDER_STAGES.findIndex((s) => s.key === status);
  return (
    <ol className="grid gap-3 sm:grid-cols-5">
      {ORDER_STAGES.map((stage, i) => {
        const done = !failed && i < current;
        const active = !failed && i === current;
        const finished = active && stage.key === "completed";
        return (
          <li
            key={stage.key}
            aria-current={active ? "step" : undefined}
            className={`flex items-center gap-3 rounded-xl border p-3 sm:flex-col sm:items-start ${
              active ? "border-primary bg-primary/15 shadow-glow" : done ? "border-success/40 bg-success/10" : "border-border bg-muted/30 opacity-60"
            }`}
          >
            <span
              className={`flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                done || finished ? "bg-success text-background" : active ? "bg-gradient-primary text-primary-foreground" : "bg-muted text-muted-foreground"
              }`}
            >
              {done || finished ? <Check className="size-4" /> : i + 1}
            </span>
            <span className="text-sm font-medium">{stage.label}</span>
          </li>
        );
      })}
      {failed && (
        <li className="flex items-center gap-3 rounded-xl border border-destructive/50 bg-destructive/15 p-3 sm:col-span-5" aria-current="step">
          <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-destructive text-destructive-foreground">
            <X className="size-4" />
          </span>
          <span className="text-sm font-medium">{FAILED_STAGE.label}</span>
        </li>
      )}
    </ol>
  );
}

export function StatusBadge({ status, label }: { status: string; label: string }) {
  const tone =
    status === "completed" || status === "confirmed" || status === "resolved" || status === "approved"
      ? "bg-success/15 text-success"
      : status === "failed_refunded" || status === "expired" || status === "refunded" || status === "rejected" || status === "closed"
        ? "bg-destructive/15 text-destructive"
        : "bg-warning/15 text-warning";
  return <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${tone}`}>{label}</span>;
}
