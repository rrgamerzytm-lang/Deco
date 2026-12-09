import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, RefreshCw, ShieldCheck, Wallet, XCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { formatUsd, PAYMENT_METHOD_KEYS, PAYMENT_METHODS, type PaymentMethodKey } from "@/lib/catalog";
import { getAuthHeaders } from "@/lib/firestore.service";
import { formatDateTime } from "@/lib/format";
import {
  INVOICE_STATUS_KEYS,
  invoiceStatusLabel,
  invoiceStatusTone,
  type ChainWatcherStatus,
  type CheckoutModeSetting,
  type MerchantWalletConfig,
  type PaymentAuditLogRecord,
  type PaymentGatewayConfigStatus,
  type PaymentInvoiceRecord,
  type WalletAddressMap,
} from "@/lib/payments.types";
import { usePaymentWebSocket } from "@/lib/use-payment-ws";
import { fieldClass, PanelState, Pill } from "./ui";

const EMPTY_ADDRESSES: Record<PaymentMethodKey, string> = {
  USDT: "",
  BTC: "",
  ETH: "",
  LTC: "",
  SOL: "",
  USDC: "",
};

const ADDRESS_PLACEHOLDERS: Record<PaymentMethodKey, string> = {
  USDT: "T... (Tron TRC-20 public address)",
  BTC: "bc1... or 1.../3... (Bitcoin public address)",
  ETH: "0x... (Ethereum public address)",
  LTC: "ltc1... or L.../M... (Litecoin public address)",
  SOL: "Solana base58 public address",
  USDC: "0x... (Ethereum ERC-20 public address)",
};

export function PaymentsPanel() {
  const [statusFilter, setStatusFilter] = useState("");
  const [currencyFilter, setCurrencyFilter] = useState("");
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});
  const [walletDraft, setWalletDraft] = useState<Record<PaymentMethodKey, string>>(EMPTY_ADDRESSES);
  const [liveApprovedDraft, setLiveApprovedDraft] = useState(false);
  const [checkoutModeDraft, setCheckoutModeDraft] = useState<CheckoutModeSetting>("auto");
  const [walletDirty, setWalletDirty] = useState(false);

  const queryClient = useQueryClient();
  const { watchers: wsWatchers } = usePaymentWebSocket({ channel: "admin" });

  const paymentsQ = useQuery({
    queryKey: ["admin", "payments", statusFilter, currencyFilter],
    queryFn: async () => {
      const headers = await getAuthHeaders();
      const params = new URLSearchParams();
      if (statusFilter) params.set("status", statusFilter);
      if (currencyFilter) params.set("currency", currencyFilter);
      const qs = params.toString();
      const res = await fetch(`/api/admin/payments${qs ? `?${qs}` : ""}`, { headers });
      if (!res.ok) throw new Error("Could not load payment records.");
      return (await res.json()) as {
        ok: true;
        config: PaymentGatewayConfigStatus;
        walletConfig: MerchantWalletConfig;
        watchers: ChainWatcherStatus[];
        invoices: PaymentInvoiceRecord[];
        auditLogs: PaymentAuditLogRecord[];
      };
    },
  });

  useEffect(() => {
    const wc = paymentsQ.data?.walletConfig;
    if (!wc || walletDirty) return;
    const next: Record<PaymentMethodKey, string> = { ...EMPTY_ADDRESSES };
    for (const key of PAYMENT_METHOD_KEYS) {
      next[key] = wc.addresses[key] ?? "";
    }
    setWalletDraft(next);
    setLiveApprovedDraft(Boolean(wc.liveApproved));
    setCheckoutModeDraft(wc.checkoutMode === "sandbox_test" ? "sandbox_test" : "auto");
  }, [paymentsQ.data?.walletConfig, walletDirty]);

  const saveWalletsMut = useMutation({
    mutationFn: async (overrideCheckoutMode?: CheckoutModeSetting) => {
      const headers = await getAuthHeaders();
      const addresses: WalletAddressMap = {};
      for (const key of PAYMENT_METHOD_KEYS) {
        addresses[key] = walletDraft[key].trim();
      }
      const res = await fetch("/api/admin/payments/wallets", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify({
          addresses,
          liveApproved: liveApprovedDraft,
          checkoutMode: overrideCheckoutMode ?? checkoutModeDraft,
        }),
      });
      const json = (await res.json()) as
        | { ok: true; walletConfig: MerchantWalletConfig; config: PaymentGatewayConfigStatus }
        | { ok: false; error: string };
      if (!res.ok || !json.ok) {
        throw new Error(!json.ok ? json.error : "Could not save public receive addresses.");
      }
      return json;
    },
    onSuccess: async (res) => {
      setWalletDirty(false);
      setCheckoutModeDraft(res.walletConfig.checkoutMode);
      toast.success(
        res.walletConfig.checkoutMode === "sandbox_test"
          ? "Admin Test Sandbox enabled (test checkouts active)."
          : "Payment settings & public wallets saved.",
      );
      await queryClient.invalidateQueries({ queryKey: ["admin", "payments"] });
      await queryClient.invalidateQueries({ queryKey: ["admin", "wallet"] });
      await queryClient.invalidateQueries({ queryKey: ["payments", "config"] });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not save wallets."),
  });

  const reverifyMut = useMutation({
    mutationFn: async (invoiceId: string) => {
      const headers = await getAuthHeaders();
      const res = await fetch(`/api/payments/invoices/${encodeURIComponent(invoiceId)}/verify`, {
        method: "POST",
        headers,
      });
      const json = (await res.json()) as { ok: true; invoice: PaymentInvoiceRecord } | { ok: false; error: string };
      if (!res.ok || !json.ok) throw new Error(!json.ok ? json.error : "Re-verification failed.");
      return json.invoice;
    },
    onSuccess: async (inv) => {
      toast.success(`Invoice ${inv.invoiceId} verified: ${invoiceStatusLabel(inv.status)}.`);
      await queryClient.invalidateQueries({ queryKey: ["admin", "payments"] });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not verify invoice."),
  });

  const reviewMut = useMutation({
    mutationFn: async ({ invoiceId, decision }: { invoiceId: string; decision: "approve" | "reject" }) => {
      const headers = await getAuthHeaders();
      const res = await fetch(`/api/admin/payments/${encodeURIComponent(invoiceId)}/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify({
          decision,
          note: reviewNotes[invoiceId] ?? "",
        }),
      });
      const json = (await res.json()) as { ok: true; invoice: PaymentInvoiceRecord } | { ok: false; error: string };
      if (!res.ok || !json.ok) throw new Error(!json.ok ? json.error : "Review action failed.");
      return json.invoice;
    },
    onSuccess: async (inv) => {
      toast.success(`Invoice ${inv.invoiceId} updated to ${invoiceStatusLabel(inv.status)}.`);
      await queryClient.invalidateQueries({ queryKey: ["admin", "payments"] });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not save review decision."),
  });

  const data = paymentsQ.data;
  const invoices = data?.invoices ?? [];
  const auditLogs = data?.auditLogs ?? [];
  const cfg = data?.config;
  const watchers = wsWatchers.length > 0 ? wsWatchers : (data?.watchers ?? []);

  return (
    <div className="space-y-6">
      {cfg && (
        <section className="glass space-y-4 rounded-2xl p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-semibold">Payment gateway ({cfg.providerLabel})</h2>
              <p className="mt-1 text-xs text-muted-foreground">
                {cfg.mode === "sandbox_test"
                  ? "Admin Test Sandbox is active — lets you test checkout, simulated confirmation, and Owner Wallet withdrawals with no real funds."
                  : cfg.mode === "awaiting_configuration"
                    ? "Awaiting production configuration — add your public receive addresses below (or enable Admin Test Sandbox to try checkout without wallets)."
                    : cfg.mode === "sandbox"
                      ? "Provider sandbox gateway active for invoice verification."
                      : "Direct WebSocket & public on-chain verification is live."}
              </p>
            </div>
            <Pill tone={cfg.mode === "awaiting_configuration" || cfg.mode === "sandbox_test" ? "warn" : "ok"}>
              {cfg.mode === "sandbox_test"
                ? "Admin Test Sandbox"
                : cfg.mode === "awaiting_configuration"
                  ? "Awaiting configuration"
                  : cfg.mode === "sandbox"
                    ? "Sandbox active"
                    : "Live active"}
            </Pill>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-muted/20 p-3.5">
            <div className="text-xs">
              <p className="font-medium text-foreground">Checkout Mode</p>
              <p className="text-muted-foreground">
                Switch between Production Mode (real public wallets / provider) and Admin Test Sandbox.
              </p>
            </div>
            <div className="inline-flex rounded-lg border border-border bg-background/60 p-1">
              <button
                type="button"
                disabled={saveWalletsMut.isPending}
                onClick={() => {
                  setCheckoutModeDraft("auto");
                  saveWalletsMut.mutate("auto");
                }}
                className={`whitespace-nowrap shrink-0 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  checkoutModeDraft === "auto"
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                Production Mode
              </button>
              <button
                type="button"
                disabled={saveWalletsMut.isPending}
                onClick={() => {
                  setCheckoutModeDraft("sandbox_test");
                  saveWalletsMut.mutate("sandbox_test");
                }}
                className={`whitespace-nowrap shrink-0 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  checkoutModeDraft === "sandbox_test"
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                Admin Test Sandbox
              </button>
            </div>
          </div>

          {cfg.missingRequirements.length > 0 && (
            <div className="flex items-start gap-2 rounded-xl border border-warning/35 bg-warning/10 p-3 text-xs text-warning">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" />
              <span>{cfg.missingRequirements.join(" · ")}</span>
            </div>
          )}
        </section>
      )}

      <section className="glass space-y-4 rounded-2xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Wallet className="size-4 text-primary-glow" />
            <h2 className="font-semibold">Public Receive Wallets (Zero API Keys)</h2>
          </div>
          {data?.walletConfig?.updatedAt && (
            <span className="text-xs text-muted-foreground">
              Updated {formatDateTime(data.walletConfig.updatedAt)}
            </span>
          )}
        </div>

        <p className="rounded-xl border border-warning/35 bg-warning/10 p-3 text-xs text-warning">
          Only paste your <strong>public receive wallet addresses</strong> (one per network you want to accept). Never
          enter private keys or recovery seed phrases anywhere.
        </p>

        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            saveWalletsMut.mutate(undefined);
          }}
        >
          <div className="grid gap-3 md:grid-cols-2">
            {PAYMENT_METHODS.map((pm) => {
              const rate = cfg?.supportedMethods.find((m) => m.key === pm.key)?.liveRateUsd;
              return (
                <label key={pm.key} className="block text-sm">
                  <span className="mb-1 flex items-center justify-between text-xs text-muted-foreground">
                    <span>
                      <strong className="text-foreground">{pm.label}</strong> · {pm.network}
                    </span>
                    {rate ? <span className="font-mono">{formatUsd(rate)}</span> : null}
                  </span>
                  <input
                    type="text"
                    className={`${fieldClass} font-mono text-xs`}
                    placeholder={ADDRESS_PLACEHOLDERS[pm.key]}
                    maxLength={128}
                    value={walletDraft[pm.key]}
                    onChange={(e) => {
                      setWalletDirty(true);
                      setWalletDraft((prev) => ({ ...prev, [pm.key]: e.target.value }));
                    }}
                  />
                </label>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
            <label className="flex cursor-pointer items-center gap-2.5 text-sm">
              <input
                type="checkbox"
                className="size-4 accent-primary"
                checked={liveApprovedDraft}
                onChange={(e) => {
                  setWalletDirty(true);
                  setLiveApprovedDraft(e.target.checked);
                }}
              />
              <span>Approve live WebSocket checkout for configured wallets</span>
            </label>

            <Button type="submit" variant="glow" disabled={saveWalletsMut.isPending}>
              {saveWalletsMut.isPending ? "Saving…" : "Save Public Wallets"}
            </Button>
          </div>
        </form>
      </section>

      {watchers.length > 0 && (
        <section className="glass rounded-2xl p-5">
          <h2 className="mb-3 font-semibold">Blockchain WebSocket Watchers</h2>
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {watchers.map((w) => (
              <div key={w.network} className="rounded-xl border border-border bg-muted/20 p-3 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-foreground">{w.network}</span>
                  <Pill tone={w.connected ? "ok" : w.activeInvoices > 0 ? "warn" : "muted"}>
                    {w.connected ? "Listening" : w.activeInvoices > 0 ? "Reconnecting" : "Idle"}
                  </Pill>
                </div>
                <p className="mt-1 text-muted-foreground">
                  Active invoices: {w.activeInvoices} · Last event: {w.lastEventAt ? formatDateTime(w.lastEventAt) : "—"}
                </p>
              </div>
            ))}
          </div>
        </section>
      )}

      <div className="flex flex-wrap gap-3">
        <label className="min-w-48 flex-1 text-sm sm:flex-none">
          <span className="mb-1 block text-muted-foreground">Payment status</span>
          <select className={fieldClass} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="">All statuses</option>
            {INVOICE_STATUS_KEYS.map((s) => (
              <option key={s} value={s}>
                {invoiceStatusLabel(s)}
              </option>
            ))}
          </select>
        </label>

        <label className="min-w-48 flex-1 text-sm sm:flex-none">
          <span className="mb-1 block text-muted-foreground">Currency</span>
          <select className={fieldClass} value={currencyFilter} onChange={(e) => setCurrencyFilter(e.target.value)}>
            <option value="">All currencies</option>
            {PAYMENT_METHODS.map((pm) => (
              <option key={pm.key} value={pm.key}>
                {pm.label} ({pm.network})
              </option>
            ))}
          </select>
        </label>
      </div>

      <PanelState
        loading={paymentsQ.isPending}
        error={paymentsQ.isError}
        empty={invoices.length === 0 && "No payment invoices recorded for the selected filters."}
      >
        <ul className="space-y-4">
          {invoices.map((inv) => (
            <li key={inv.invoiceId} className="glass space-y-4 rounded-2xl p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-bold">{inv.invoiceId}</span>
                    <Pill tone={invoiceStatusTone(inv.status)}>{invoiceStatusLabel(inv.status)}</Pill>
                    {inv.reviewRequired && <Pill tone="warn">Review Required</Pill>}
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Order <span className="font-mono text-foreground">{inv.orderNumber}</span> · Customer{" "}
                    <span className="text-foreground">{inv.customerEmail}</span> · Ref #{inv.providerPaymentId}
                  </p>
                </div>

                <div className="text-right">
                  <div className="font-display font-bold">{inv.expectedAmount}</div>
                  <div className="text-xs text-muted-foreground">
                    {formatUsd(inv.expectedUsd)} · {inv.currency} ({inv.network})
                  </div>
                </div>
              </div>

              <div className="grid gap-4 text-xs lg:grid-cols-2">
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 rounded-xl border border-border bg-muted/20 p-3">
                  <dt className="text-muted-foreground">Deposit address</dt>
                  <dd className="break-all font-mono">{inv.payAddress}</dd>
                  <dt className="text-muted-foreground">Transaction ID</dt>
                  <dd className="break-all font-mono">{inv.txId ?? "—"}</dd>
                  <dt className="text-muted-foreground">Received amount</dt>
                  <dd>{inv.receivedAmount ?? "—"}</dd>
                  <dt className="text-muted-foreground">Verification note</dt>
                  <dd className="text-foreground">{inv.verificationReason ?? "—"}</dd>
                </dl>

                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 rounded-xl border border-border bg-muted/20 p-3">
                  <dt className="text-muted-foreground">createdAt</dt>
                  <dd className="font-mono">{formatDateTime(inv.createdAt)}</dd>
                  <dt className="text-muted-foreground">expiresAt</dt>
                  <dd className="font-mono">{formatDateTime(inv.expiresAt)}</dd>
                  <dt className="text-muted-foreground">transactionTimestamp</dt>
                  <dd className="font-mono">{formatDateTime(inv.transactionTimestamp)}</dd>
                  <dt className="text-muted-foreground">firstSeenAt</dt>
                  <dd className="font-mono">{formatDateTime(inv.firstSeenAt)}</dd>
                  <dt className="text-muted-foreground">verifiedAt</dt>
                  <dd className="font-mono">{formatDateTime(inv.verifiedAt)}</dd>
                  <dt className="text-muted-foreground">confirmedAt</dt>
                  <dd className="font-mono">{formatDateTime(inv.confirmedAt)}</dd>
                </dl>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={reverifyMut.isPending}
                  onClick={() => reverifyMut.mutate(inv.invoiceId)}
                >
                  <RefreshCw className={reverifyMut.isPending ? "animate-spin" : ""} />
                  Re-verify on chain
                </Button>

                {(inv.status === "late_payment" || inv.status === "manual_review") && (
                  <>
                    <input
                      className={`${fieldClass} max-w-xs`}
                      placeholder="Review note (optional)"
                      maxLength={500}
                      value={reviewNotes[inv.invoiceId] ?? ""}
                      onChange={(e) =>
                        setReviewNotes((prev) => ({ ...prev, [inv.invoiceId]: e.target.value }))
                      }
                    />
                    <Button
                      size="sm"
                      variant="glow"
                      disabled={reviewMut.isPending}
                      onClick={() => reviewMut.mutate({ invoiceId: inv.invoiceId, decision: "approve" })}
                    >
                      <CheckCircle2 className="size-4" /> Approve payment
                    </Button>
                    <Button
                      size="sm"
                      variant="destructive"
                      disabled={reviewMut.isPending}
                      onClick={() => reviewMut.mutate({ invoiceId: inv.invoiceId, decision: "reject" })}
                    >
                      <XCircle className="size-4" /> Reject
                    </Button>
                  </>
                )}
              </div>
            </li>
          ))}
        </ul>
      </PanelState>

      {auditLogs.length > 0 && (
        <section className="glass rounded-2xl p-5">
          <div className="flex items-center gap-2">
            <ShieldCheck className="size-4 text-primary-glow" />
            <h2 className="font-semibold">Recent payment audit logs</h2>
          </div>
          <ul className="mt-3 divide-y divide-border text-xs">
            {auditLogs.slice(0, 30).map((log) => (
              <li key={log.id} className="grid grid-cols-[minmax(0,1fr)_auto] gap-3 py-2.5">
                <div className="min-w-0">
                  <span className="font-mono font-semibold text-foreground">{log.invoiceId}</span>{" "}
                  <span className="text-muted-foreground">({log.orderNumber})</span> ·{" "}
                  <span className="font-medium capitalize">{log.action.replace(/_/g, " ")}</span>
                  <p className="mt-0.5 truncate text-muted-foreground">
                    {log.note} {log.txId ? `· Tx: ${log.txId}` : ""}
                  </p>
                </div>
                <span className="shrink-0 font-mono text-muted-foreground">{formatDateTime(log.timestamp)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
