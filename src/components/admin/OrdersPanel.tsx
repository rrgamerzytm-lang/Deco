import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ProductImage } from "@/components/ProductCard";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/lib/auth";
import { formatUsd, type OrderStatus } from "@/lib/catalog";
import { getAuthHeaders, listOrdersAdmin, type OrderRecord, updateOrderAdmin } from "@/lib/firestore.service";
import { formatDateTime } from "@/lib/format";
import { invoiceStatusLabel, invoiceStatusTone, type PaymentInvoiceRecord } from "@/lib/payments.types";
import { areaClass, fieldClass, ORDER_STATUS_OPTIONS, PanelState, Pill, StatusBadge } from "./ui";

const FILTERS = [
  { value: "", label: "All orders" },
  { value: "queue", label: "Fulfillment queue" },
  ...ORDER_STATUS_OPTIONS,
];

export function OrdersPanel() {
  const [status, setStatus] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const orders = useQuery({
    queryKey: ["admin", "orders", status],
    queryFn: () => listOrdersAdmin(status),
  });
  const list = orders.data ?? [];

  return (
    <div className="space-y-4">
      <label className="block max-w-xs text-sm">
        <span className="mb-1 block text-muted-foreground">Show</span>
        <select className={fieldClass} value={status} onChange={(e) => setStatus(e.target.value)}>
          {FILTERS.map((f) => (
            <option key={f.value} value={f.value}>
              {f.label}
            </option>
          ))}
        </select>
      </label>
      <PanelState loading={orders.isPending} error={orders.isError} empty={list.length === 0 && "No orders here yet."}>
        <ul className="space-y-3">
          {list.map((o) => (
            <li key={o.id} className="glass rounded-2xl">
              <button
                type="button"
                className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-3 p-4 text-left"
                aria-expanded={open === o.id}
                onClick={() => setOpen(open === o.id ? null : o.id)}
              >
                <span className="min-w-0">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold">{o.orderNumber}</span>
                    <StatusBadge status={o.status} />
                    <Pill tone={invoiceStatusTone(o.paymentStatus)}>{invoiceStatusLabel(o.paymentStatus)}</Pill>
                    {o.isTest && <Pill tone="warn">Legacy test</Pill>}
                  </span>
                  <span className="mt-1 block truncate text-sm text-muted-foreground">
                    {o.email} · {o.paymentMethod} ({o.paymentNetwork}) · {formatDateTime(o.createdAt)}
                  </span>
                </span>
                <span className="flex items-center gap-3">
                  <span className="font-semibold">{formatUsd(o.totalUsd)}</span>
                  <ChevronDown className={`size-4 text-muted-foreground transition-transform ${open === o.id ? "rotate-180" : ""}`} />
                </span>
              </button>
              {open === o.id && <OrderDetail order={o} />}
            </li>
          ))}
        </ul>
      </PanelState>
    </div>
  );
}

function OrderDetail({ order }: { order: OrderRecord }) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<OrderStatus>(order.status);
  const [note, setNote] = useState("");
  const [deliveryInfo, setDeliveryInfo] = useState("");

  const invoiceQ = useQuery({
    queryKey: ["payments", "order", order.orderNumber],
    queryFn: async () => {
      const headers = await getAuthHeaders();
      const res = await fetch(`/api/payments/orders/${encodeURIComponent(order.orderNumber)}`, { headers });
      if (!res.ok) return null;
      const json = (await res.json()) as { ok: true; invoice: PaymentInvoiceRecord };
      return json.invoice;
    },
  });

  const inv = invoiceQ.data ?? null;
  const history = [...(order.fulfillmentRecords ?? [])].sort((a, b) => a.createdAt.localeCompare(b.createdAt));

  const save = useMutation({
    mutationFn: () =>
      updateOrderAdmin({
        orderId: order.id,
        userId: order.userId,
        adminUid: user?.uid ?? "admin",
        status,
        note,
        deliveryInfo,
        currentPaymentStatus: order.paymentStatus,
        syncedInvoice: inv,
      }),
    onSuccess: async () => {
      toast.success("Order updated.");
      setNote("");
      setDeliveryInfo("");
      await queryClient.invalidateQueries({ queryKey: ["admin"] });
    },
    onError: () => toast.error("Could not update the order."),
  });

  return (
    <div className="grid gap-6 border-t border-border p-4 lg:grid-cols-2">
      <div className="space-y-5">
        <div>
          <h3 className="text-sm font-semibold">Items</h3>
          <ul className="mt-2 space-y-2">
            {(order.items ?? []).map((item) => (
              <li key={item.id} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 text-sm">
                <ProductImage src={item.image} alt={item.name} className="size-10 rounded-lg" />
                <span className="min-w-0">
                  <span className="block truncate font-medium">{item.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">{item.type}</span>
                </span>
                <span className="text-muted-foreground">
                  {item.quantity} × {formatUsd(item.unitPriceUsd)}
                </span>
              </li>
            ))}
          </ul>
        </div>

        <div>
          <h3 className="text-sm font-semibold">Payment & Timestamp Verification</h3>
          <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-xs">
            <dt className="text-muted-foreground">Invoice ID</dt>
            <dd className="font-mono">{inv?.invoiceId ?? order.invoiceId ?? "—"}</dd>
            <dt className="text-muted-foreground">Method</dt>
            <dd>
              {inv?.currency ?? order.paymentMethod} · {inv?.network ?? order.paymentNetwork}
            </dd>
            <dt className="text-muted-foreground">Amount</dt>
            <dd>
              {formatUsd(order.totalUsd)} ({inv?.expectedAmount ?? order.cryptoAmount})
            </dd>
            <dt className="text-muted-foreground">Status</dt>
            <dd>{invoiceStatusLabel(inv?.status ?? order.paymentStatus)}</dd>
            <dt className="text-muted-foreground">TxID</dt>
            <dd className="break-all font-mono">{inv?.txId ?? order.txReference ?? "—"}</dd>
            <dt className="text-muted-foreground">createdAt</dt>
            <dd className="font-mono">{formatDateTime(inv?.createdAt ?? order.createdAt)}</dd>
            <dt className="text-muted-foreground">expiresAt</dt>
            <dd className="font-mono">{formatDateTime(inv?.expiresAt ?? order.expiresAt)}</dd>
            <dt className="text-muted-foreground">transactionTimestamp</dt>
            <dd className="font-mono">{formatDateTime(inv?.transactionTimestamp ?? order.transactionTimestamp)}</dd>
            <dt className="text-muted-foreground">firstSeenAt</dt>
            <dd className="font-mono">{formatDateTime(inv?.firstSeenAt ?? order.firstSeenAt)}</dd>
            <dt className="text-muted-foreground">verifiedAt</dt>
            <dd className="font-mono">{formatDateTime(inv?.verifiedAt ?? order.verifiedAt)}</dd>
            <dt className="text-muted-foreground">confirmedAt</dt>
            <dd className="font-mono">{formatDateTime(inv?.confirmedAt ?? order.confirmedAt)}</dd>
          </dl>
        </div>

        <div>
          <h3 className="text-sm font-semibold">History</h3>
          <ol className="mt-2 space-y-2 text-sm">
            {history.map((h) => (
              <li key={h.id} className="rounded-lg border border-border bg-muted/20 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <StatusBadge status={h.stage} />
                  <span className="text-xs text-muted-foreground">{formatDateTime(h.createdAt)}</span>
                </div>
                {h.note && <p className="mt-2 text-muted-foreground">{h.note}</p>}
                {h.deliveryInfo && <p className="mt-1 break-words">Delivery: {h.deliveryInfo}</p>}
              </li>
            ))}
          </ol>
        </div>
      </div>

      <form
        className="space-y-3 self-start rounded-xl border border-border bg-muted/20 p-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <h3 className="text-sm font-semibold">Update order</h3>
        <label className="block text-sm">
          <span className="mb-1 block text-muted-foreground">Status</span>
          <select className={fieldClass} value={status} onChange={(e) => setStatus(e.target.value as OrderStatus)}>
            {ORDER_STATUS_OPTIONS.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-sm">
          <span className="mb-1 block text-muted-foreground">Note for the customer (optional)</span>
          <textarea className={areaClass} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        <label className="block text-sm">
          <span className="mb-1 block text-muted-foreground">Delivery details (optional)</span>
          <textarea
            className={areaClass}
            maxLength={1000}
            value={deliveryInfo}
            onChange={(e) => setDeliveryInfo(e.target.value)}
          />
        </label>
        <Button type="submit" variant="glow" disabled={save.isPending}>
          {save.isPending ? "Saving…" : "Save update"}
        </Button>
      </form>
    </div>
  );
}
