import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { formatUsd } from "@/lib/catalog";
import {
  listCustomersAdmin,
  listReviewsAdmin,
  listTicketsAdmin,
  moderateReviewAdmin,
  type SupportTicketRecord,
  updateTicketAdmin,
} from "@/lib/firestore.service";
import { formatDate, formatDateTime } from "@/lib/format";
import { areaClass, fieldClass, PanelState, Pill } from "./ui";

type ReviewAction = "approved" | "rejected" | "pending" | "delete";

export function ReviewsPanel() {
  const queryClient = useQueryClient();
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const reviews = useQuery({ queryKey: ["admin", "reviews"], queryFn: () => listReviewsAdmin() });
  const list = reviews.data ?? [];

  const act = useMutation({
    mutationFn: (v: { id: string; action: ReviewAction }) => moderateReviewAdmin(v.id, v.action),
    onSuccess: async () => {
      toast.success("Review updated.");
      setConfirmId(null);
      await queryClient.invalidateQueries({ queryKey: ["admin", "reviews"] });
      await queryClient.invalidateQueries({ queryKey: ["public-reviews"] });
    },
    onError: () => toast.error("Could not update the review."),
  });

  return (
    <PanelState loading={reviews.isPending} error={reviews.isError} empty={list.length === 0 && "No reviews yet."}>
      <ul className="space-y-3">
        {list.map((r) => (
          <li key={r.id} className="glass rounded-2xl p-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{r.displayName}</span>
              <span className="text-sm text-warning" aria-label={`${r.rating} out of 5 stars`}>
                {"★".repeat(r.rating)}
                <span className="text-muted-foreground/40">{"★".repeat(Math.max(0, 5 - r.rating))}</span>
              </span>
              {r.verifiedPurchase && <Pill tone="ok">Verified purchase</Pill>}
              <Pill tone={r.status === "approved" ? "ok" : r.status === "rejected" ? "off" : "warn"}>
                {r.status === "approved" ? "Published" : r.status === "rejected" ? "Rejected" : "Waiting for review"}
              </Pill>
              <span className="ml-auto text-xs text-muted-foreground">{formatDate(r.createdAt)}</span>
            </div>
            <p className="mt-2 break-words text-sm text-muted-foreground">{r.body}</p>
            <div className="mt-3 flex flex-wrap gap-2">
              {r.status !== "approved" && (
                <Button
                  size="sm"
                  variant="glow"
                  disabled={act.isPending}
                  onClick={() => act.mutate({ id: r.id, action: "approved" })}
                >
                  Publish
                </Button>
              )}
              {r.status !== "rejected" && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={act.isPending}
                  onClick={() => act.mutate({ id: r.id, action: "rejected" })}
                >
                  Reject
                </Button>
              )}
              {confirmId === r.id ? (
                <Button
                  size="sm"
                  variant="destructive"
                  disabled={act.isPending}
                  onClick={() => act.mutate({ id: r.id, action: "delete" })}
                >
                  Confirm delete
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={act.isPending}
                  onClick={() => setConfirmId(r.id)}
                >
                  Delete
                </Button>
              )}
            </div>
          </li>
        ))}
      </ul>
    </PanelState>
  );
}

type TicketStatus = "open" | "in_progress" | "resolved" | "closed";
const TICKET_STATUSES: { value: TicketStatus; label: string }[] = [
  { value: "open", label: "Open" },
  { value: "in_progress", label: "In progress" },
  { value: "resolved", label: "Resolved" },
  { value: "closed", label: "Closed" },
];

export function TicketsPanel() {
  const tickets = useQuery({ queryKey: ["admin", "tickets"], queryFn: () => listTicketsAdmin() });
  const list = tickets.data ?? [];
  return (
    <PanelState loading={tickets.isPending} error={tickets.isError} empty={list.length === 0 && "No support requests yet."}>
      <ul className="space-y-3">
        {list.map((t) => (
          <TicketCard key={t.id} ticket={t} />
        ))}
      </ul>
    </PanelState>
  );
}

function TicketCard({ ticket }: { ticket: SupportTicketRecord }) {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<TicketStatus>(
    TICKET_STATUSES.find((s) => s.value === ticket.status)?.value ?? "open",
  );
  const [reply, setReply] = useState(ticket.adminReply ?? "");

  const save = useMutation({
    mutationFn: () => updateTicketAdmin(ticket.id, status, reply),
    onSuccess: async () => {
      toast.success("Support request updated.");
      await queryClient.invalidateQueries({ queryKey: ["admin", "tickets"] });
    },
    onError: () => toast.error("Could not update the support request."),
  });

  return (
    <li className="glass rounded-2xl p-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold">{ticket.ticketNumber}</span>
        <Pill tone={ticket.status === "open" ? "warn" : ticket.status === "in_progress" ? "muted" : "ok"}>
          {TICKET_STATUSES.find((s) => s.value === ticket.status)?.label ?? ticket.status}
        </Pill>
        <Pill>{ticket.category}</Pill>
        <span className="ml-auto text-xs text-muted-foreground">{formatDateTime(ticket.createdAt)}</span>
      </div>
      <p className="mt-2 font-medium">{ticket.subject}</p>
      <p className="mt-1 text-xs text-muted-foreground">
        {ticket.name} · {ticket.email}
        {ticket.orderNumber ? ` · Order ${ticket.orderNumber}` : ""}
      </p>
      <p className="mt-2 whitespace-pre-wrap break-words text-sm text-muted-foreground">{ticket.message}</p>
      <form
        className="mt-4 grid gap-3 sm:grid-cols-[12rem_minmax(0,1fr)_auto] sm:items-end"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <label className="block text-sm">
          <span className="mb-1 block text-muted-foreground">Status</span>
          <select className={fieldClass} value={status} onChange={(e) => setStatus(e.target.value as TicketStatus)}>
            {TICKET_STATUSES.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-sm">
          <span className="mb-1 block text-muted-foreground">Your reply</span>
          <textarea
            className={areaClass}
            maxLength={3000}
            value={reply}
            onChange={(e) => setReply(e.target.value)}
          />
        </label>
        <Button type="submit" variant="glow" disabled={save.isPending}>
          {save.isPending ? "Saving…" : "Save"}
        </Button>
      </form>
    </li>
  );
}

export function CustomersPanel() {
  const customers = useQuery({ queryKey: ["admin", "customers"], queryFn: () => listCustomersAdmin() });
  const list = customers.data ?? [];
  return (
    <PanelState loading={customers.isPending} error={customers.isError} empty={list.length === 0 && "No customers yet."}>
      <ul className="space-y-2">
        {list.map((c) => (
          <li key={c.id} className="glass grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-2xl p-4">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="truncate font-medium">{c.displayName}</span>
                {c.isAdmin && <Pill tone="ok">Admin</Pill>}
              </div>
              <div className="truncate text-xs text-muted-foreground">
                {c.email} · Joined {formatDate(c.createdAt)}
              </div>
            </div>
            <div className="text-right text-sm">
              <div className="font-semibold">{formatUsd(c.spent)}</div>
              <div className="text-xs text-muted-foreground">
                {c.orders} order{c.orders === 1 ? "" : "s"}
              </div>
            </div>
          </li>
        ))}
      </ul>
    </PanelState>
  );
}
