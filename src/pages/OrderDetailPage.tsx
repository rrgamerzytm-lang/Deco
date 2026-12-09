import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { AlertTriangle, CheckCircle2, Clock, Copy, FlaskConical, RefreshCw, ShieldAlert, Wallet } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Pill } from "@/components/admin/ui";
import { fieldClass, Page, PageError } from "@/components/Page";
import { PageLoader, ProductImage } from "@/components/ProductCard";
import { StatusTimeline } from "@/components/StatusTimeline";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/lib/auth";
import { useCart } from "@/lib/cart";
import { formatUsd, orderStatusLabel } from "@/lib/catalog";
import { getAuthHeaders, getOrderById } from "@/lib/firestore.service";
import { formatDateTime } from "@/lib/format";
import { invoiceStatusLabel, invoiceStatusTone, type PaymentInvoiceRecord } from "@/lib/payments.types";
import { usePaymentWebSocket } from "@/lib/use-payment-ws";

const orderQuery = (orderId: string) =>
  queryOptions({
    queryKey: ["orders", orderId],
    queryFn: () => getOrderById(orderId),
  });

function Countdown({ until }: { until: string }) {
  const [left, setLeft] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => setLeft(Math.max(0, new Date(until).getTime() - Date.now()));
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [until]);
  if (left == null) return null;
  const m = Math.floor(left / 60000);
  const s = Math.floor((left % 60000) / 1000);
  return (
    <span className="font-mono font-semibold">
      {left === 0 ? "window elapsed" : `${m}:${String(s).padStart(2, "0")}`}
    </span>
  );
}

export function OrderDetailPage() {
  const { orderId } = useParams({ from: "/_authenticated/orders/$orderId" });
  const { user, isAdmin } = useAuth();
  const { clear } = useCart();
  const { data: order, isPending, isError } = useQuery(orderQuery(orderId));
  const queryClient = useQueryClient();
  const [txInput, setTxInput] = useState("");
  const cartClearedForOrderRef = useRef<string | null>(null);
  const { connected: wsConnected, latestInvoice } = usePaymentWebSocket({
    orderNumber: order?.orderNumber ?? null,
  });

  const invoiceQ = useQuery({
    queryKey: ["payments", "order", order?.orderNumber],
    enabled: Boolean(order?.orderNumber),
    queryFn: async () => {
      const headers = await getAuthHeaders();
      const res = await fetch(`/api/payments/orders/${encodeURIComponent(order!.orderNumber)}`, { headers });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error("Unable to load payment verification record.");
      const json = (await res.json()) as { ok: true; invoice: PaymentInvoiceRecord };
      return json.invoice;
    },
    refetchInterval: (q) => {
      if (wsConnected) return false;
      const st = q.state.data?.status;
      return st === "pending" || st === "confirming" ? 30_000 : false;
    },
  });

  const invoice =
    latestInvoice && latestInvoice.orderNumber === order?.orderNumber
      ? latestInvoice
      : (invoiceQ.data ?? null);
  const effectiveStatus = invoice?.status ?? order?.paymentStatus ?? "pending";
  const effectiveAddress = invoice?.payAddress ?? order?.paymentAddress ?? "";
  const effectiveAmount = invoice?.expectedAmount ?? order?.cryptoAmount ?? "";
  const effectiveNetwork = invoice?.network ?? order?.paymentNetwork ?? "";
  const effectiveCurrency = invoice?.currency ?? order?.paymentMethod ?? "";
  const effectiveTxId = invoice?.txId ?? order?.txReference ?? null;
  const createdAt = invoice?.createdAt ?? order?.createdAt ?? null;
  const expiresAt = invoice?.expiresAt ?? order?.expiresAt ?? "";
  const txTimestamp = invoice?.transactionTimestamp ?? order?.transactionTimestamp ?? null;
  const firstSeenAt = invoice?.firstSeenAt ?? order?.firstSeenAt ?? null;
  const verifiedAt = invoice?.verifiedAt ?? order?.verifiedAt ?? null;
  const confirmedAt = invoice?.confirmedAt ?? order?.confirmedAt ?? null;

  // Clear customer's cart ONLY once the payment is independently confirmed.
  useEffect(() => {
    if (!order) return;
    if (effectiveStatus === "confirmed" && cartClearedForOrderRef.current !== order.id) {
      cartClearedForOrderRef.current = order.id;
      clear();
    }
  }, [order, effectiveStatus, clear]);

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ["orders", orderId] });
    await queryClient.invalidateQueries({ queryKey: ["payments", "order", order?.orderNumber] });
  };

  const submitTx = useMutation({
    mutationFn: async () => {
      if (!invoice) throw new Error("No active provider invoice is attached to this order.");
      const headers = await getAuthHeaders();
      const res = await fetch(`/api/payments/invoices/${encodeURIComponent(invoice.invoiceId)}/tx`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify({ txId: txInput.trim() }),
      });
      const data = (await res.json()) as { ok: true; invoice: PaymentInvoiceRecord } | { ok: false; error: string };
      if (!res.ok || !data.ok) {
        throw new Error(!data.ok ? data.error : "Transaction verification failed.");
      }
      return data.invoice;
    },
    onSuccess: async (inv) => {
      setTxInput("");
      toast.success(`Transaction checked: ${invoiceStatusLabel(inv.status)}.`);
      await refresh();
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not submit transaction ID."),
  });

  const reverify = useMutation({
    mutationFn: async () => {
      if (!invoice) throw new Error("No active provider invoice is attached to this order.");
      const headers = await getAuthHeaders();
      const res = await fetch(`/api/payments/invoices/${encodeURIComponent(invoice.invoiceId)}/verify`, {
        method: "POST",
        headers,
      });
      const data = (await res.json()) as { ok: true; invoice: PaymentInvoiceRecord } | { ok: false; error: string };
      if (!res.ok || !data.ok) {
        throw new Error(!data.ok ? data.error : "Could not verify payment status.");
      }
      return data.invoice;
    },
    onSuccess: async (inv) => {
      toast.success(`Verification status: ${invoiceStatusLabel(inv.status)}.`);
      await refresh();
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Verification check failed."),
  });

  const simulateTest = useMutation({
    mutationFn: async () => {
      if (!invoice) throw new Error("No active test invoice is attached to this order.");
      const headers = await getAuthHeaders();
      const res = await fetch(`/api/payments/invoices/${encodeURIComponent(invoice.invoiceId)}/simulate-test`, {
        method: "POST",
        headers,
      });
      const data = (await res.json()) as { ok: true; invoice: PaymentInvoiceRecord } | { ok: false; error: string };
      if (!res.ok || !data.ok) {
        throw new Error(!data.ok ? data.error : "Could not simulate test payment.");
      }
      return data.invoice;
    },
    onSuccess: async () => {
      toast.success("Test payment confirmed! Balance credited to Owner Wallet (Test Sandbox).");
      await refresh();
      await queryClient.invalidateQueries({ queryKey: ["admin", "wallet"] });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Test simulation failed."),
  });

  if (isPending) return <PageLoader />;
  if (isError) return <PageError message="This order couldn't be loaded. Please try again." />;
  if (!order) return <PageError message="Order not found." />;

  const displayOrderStage =
    effectiveStatus === "confirmed" && order.status === "order_received" ? "payment_confirmed" : order.status;

  const canPayOrSubmitTx = effectiveStatus === "pending" || effectiveStatus === "confirming";
  const isSandboxInvoice = Boolean(invoice?.isTest || invoice?.provider === "sandbox_test" || order.isTest);

  return (
    <Page
      title={`Order ${order.orderNumber}`}
      intro={`Placed ${formatDateTime(order.createdAt)} · ${orderStatusLabel(displayOrderStage)}`}
    >
      <div className="space-y-6">
        <section className="glass rounded-2xl p-6">
          <h2 className="mb-4 text-lg font-semibold">Fulfillment stages</h2>
          <StatusTimeline status={displayOrderStage} />
        </section>

        <div className="grid gap-6 lg:grid-cols-2">
          <section className="glass space-y-4 rounded-2xl p-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-lg font-semibold">Payment ({effectiveCurrency})</h2>
                {invoice && (
                  <p className="text-xs text-muted-foreground">
                    Invoice <span className="font-mono">{invoice.invoiceId}</span> · Provider: {invoice.provider}
                  </p>
                )}
              </div>
              <Pill tone={invoiceStatusTone(effectiveStatus)}>{invoiceStatusLabel(effectiveStatus)}</Pill>
            </div>

            {canPayOrSubmitTx && (
              <>
                <div className="flex flex-col gap-3 rounded-xl border border-border bg-muted/20 p-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0 space-y-1 text-sm">
                    <p className="text-xs text-muted-foreground">{effectiveNetwork}</p>
                    <p className="font-display text-lg font-bold">{effectiveAmount}</p>
                    <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <Clock className="size-3.5" /> Expires {formatDateTime(expiresAt)} (<Countdown until={expiresAt} />)
                    </p>
                  </div>
                  {invoice && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={reverify.isPending}
                      onClick={() => reverify.mutate()}
                    >
                      <RefreshCw className={reverify.isPending ? "animate-spin" : ""} />
                      {reverify.isPending ? "Checking…" : "Verify Status"}
                    </Button>
                  )}
                </div>

                <div className="space-y-1">
                  <span className="text-xs text-muted-foreground">
                    {isSandboxInvoice ? "Sandbox Test Reference" : "Provider deposit address"}
                  </span>
                  <div className="flex items-center gap-2">
                    <code className="flex-1 truncate rounded-lg border border-border bg-background/60 px-3 py-2 text-xs">
                      {effectiveAddress}
                    </code>
                    <Button
                      type="button"
                      variant="glass"
                      size="icon"
                      aria-label="Copy address"
                      onClick={() => {
                        void navigator.clipboard.writeText(effectiveAddress);
                        toast.success("Copied deposit address.");
                      }}
                    >
                      <Copy className="size-4" />
                    </Button>
                  </div>
                </div>

                {isSandboxInvoice && invoice && (
                  <div className="space-y-3 rounded-xl border border-primary/35 bg-primary/10 p-4 text-xs">
                    <div className="flex items-start gap-2.5">
                      <FlaskConical className="mt-0.5 size-4 shrink-0 text-primary-glow" />
                      <div>
                        <p className="font-semibold text-foreground">Test Sandbox Payment Ready</p>
                        <p className="mt-0.5 text-muted-foreground">
                          Click below to complete this test payment, clear your cart, and credit your Owner Wallet test
                          balance (no real crypto transferred).
                        </p>
                      </div>
                    </div>
                    {(isAdmin || user?.uid === order.userId) && (
                      <Button
                        type="button"
                        variant="glow"
                        className="w-full"
                        disabled={simulateTest.isPending}
                        onClick={() => simulateTest.mutate()}
                      >
                        <CheckCircle2 className="size-4" />
                        {simulateTest.isPending ? "Confirming payment…" : `Pay & Confirm ${effectiveAmount}`}
                      </Button>
                    )}
                  </div>
                )}

                {invoice && !isSandboxInvoice ? (
                  <form
                    className="space-y-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      submitTx.mutate();
                    }}
                  >
                    <label className="block text-xs text-muted-foreground" htmlFor="txid-input">
                      Submit transaction ID (hash) for blockchain verification
                    </label>
                    <div className="flex gap-2">
                      <input
                        id="txid-input"
                        className={fieldClass}
                        required
                        minLength={16}
                        maxLength={160}
                        placeholder="Paste on-chain transaction hash / signature"
                        value={txInput}
                        onChange={(e) => setTxInput(e.target.value)}
                      />
                      <Button type="submit" variant="glow" disabled={submitTx.isPending}>
                        {submitTx.isPending ? "Verifying…" : "Submit TxID"}
                      </Button>
                    </div>
                  </form>
                ) : !invoice ? (
                  <p className="rounded-xl border border-border bg-muted/20 p-3 text-xs text-muted-foreground">
                    This legacy order has no live provider invoice attached.
                  </p>
                ) : null}
              </>
            )}

            {effectiveStatus === "confirmed" && (
              <div className="space-y-3 rounded-xl border border-success/35 bg-success/10 p-4 text-sm text-success">
                <div className="flex items-start gap-3">
                  <CheckCircle2 className="mt-0.5 size-5 shrink-0" />
                  <div>
                    <p className="font-semibold">
                      {isSandboxInvoice ? "Test payment confirmed & verified" : "Payment confirmed & verified"}
                    </p>
                    <p className="mt-1 text-xs opacity-90">
                      Amount: {invoice?.receivedAmount ?? effectiveAmount} · Confirmed {formatDateTime(confirmedAt)}
                    </p>
                  </div>
                </div>
                {isAdmin && (
                  <Button asChild size="sm" variant="outline" className="w-full sm:w-auto">
                    <Link to="/admin" search={{ tab: "wallet" }}>
                      <Wallet className="size-4" /> Open Owner Wallet & Withdraw
                    </Link>
                  </Button>
                )}
              </div>
            )}

            {(effectiveStatus === "late_payment" || effectiveStatus === "manual_review") && (
              <div className="flex items-start gap-3 rounded-xl border border-warning/40 bg-warning/10 p-4 text-sm text-warning">
                <AlertTriangle className="mt-0.5 size-5 shrink-0" />
                <div className="space-y-1">
                  <p className="font-semibold">
                    {effectiveStatus === "late_payment"
                      ? "Late payment — pending administrator review"
                      : "Manual verification required"}
                  </p>
                  <p className="text-xs opacity-90">
                    {invoice?.verificationReason ??
                      "Our team is reviewing your transaction timestamp and blockchain confirmation."}
                  </p>
                </div>
              </div>
            )}

            {(effectiveStatus === "expired" ||
              effectiveStatus === "failed" ||
              effectiveStatus === "rejected" ||
              effectiveStatus === "refunded") && (
              <div className="flex items-start gap-3 rounded-xl border border-destructive/35 bg-destructive/10 p-4 text-sm text-destructive">
                <ShieldAlert className="mt-0.5 size-5 shrink-0" />
                <div className="space-y-1">
                  <p className="font-semibold">{invoiceStatusLabel(effectiveStatus)}</p>
                  {invoice?.verificationReason && <p className="text-xs opacity-90">{invoice.verificationReason}</p>}
                </div>
              </div>
            )}

            {effectiveTxId && (
              <p className="break-all text-xs text-muted-foreground">
                Recorded TxID: <span className="font-mono text-foreground">{effectiveTxId}</span>
              </p>
            )}

            <div className="rounded-xl border border-border bg-muted/15 p-4">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                UTC Timestamp Verification Record
              </h3>
              <dl className="mt-2.5 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-xs">
                <dt className="text-muted-foreground">Invoice created</dt>
                <dd className="font-mono">{formatDateTime(createdAt)}</dd>
                <dt className="text-muted-foreground">Invoice expires</dt>
                <dd className="font-mono">{formatDateTime(expiresAt)}</dd>
                <dt className="text-muted-foreground">Blockchain tx time</dt>
                <dd className="font-mono">{formatDateTime(txTimestamp)}</dd>
                <dt className="text-muted-foreground">First seen</dt>
                <dd className="font-mono">{formatDateTime(firstSeenAt)}</dd>
                <dt className="text-muted-foreground">Last verified</dt>
                <dd className="font-mono">{formatDateTime(verifiedAt)}</dd>
                <dt className="text-muted-foreground">Confirmed at</dt>
                <dd className="font-mono">{formatDateTime(confirmedAt)}</dd>
              </dl>
            </div>
          </section>

          <section className="glass space-y-4 rounded-2xl p-6">
            <h2 className="text-lg font-semibold">Items & fulfillment log</h2>
            <ul className="space-y-2.5">
              {(order.items ?? []).map((item) => (
                <li key={item.id} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 text-sm">
                  <ProductImage src={item.image} alt={item.name} className="size-11 rounded-lg bg-muted/40 p-1" />
                  <div className="min-w-0">
                    <p className="truncate font-medium">{item.name}</p>
                    <p className="text-xs text-muted-foreground">Qty {item.quantity}</p>
                  </div>
                  <span className="font-semibold">{formatUsd(item.unitPriceUsd * item.quantity)}</span>
                </li>
              ))}
            </ul>
            <div className="flex items-center justify-between border-t border-border pt-3 font-display font-bold">
              <span>Total</span>
              <span>{formatUsd(order.totalUsd)}</span>
            </div>

            <div className="border-t border-border pt-4">
              <h3 className="text-sm font-semibold">Fulfillment updates</h3>
              <ol className="mt-3 space-y-2 text-sm">
                {(order.fulfillmentRecords ?? []).map((rec) => (
                  <li key={rec.id} className="rounded-xl border border-border bg-muted/20 p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium">{orderStatusLabel(rec.stage)}</span>
                      <span className="text-xs text-muted-foreground">{formatDateTime(rec.createdAt)}</span>
                    </div>
                    {rec.note && <p className="mt-1 text-xs text-muted-foreground">{rec.note}</p>}
                    {rec.deliveryInfo && (
                      <p className="mt-1 rounded bg-primary/10 px-2 py-1 text-xs text-foreground">
                        Delivery: {rec.deliveryInfo}
                      </p>
                    )}
                  </li>
                ))}
              </ol>
            </div>
          </section>
        </div>

        <div className="flex justify-between">
          <Button asChild variant="glass">
            <Link to="/account">Back to my account</Link>
          </Button>
          <Button asChild variant="ghost">
            <Link to="/support">Need help with this order?</Link>
          </Button>
        </div>
      </div>
    </Page>
  );
}
