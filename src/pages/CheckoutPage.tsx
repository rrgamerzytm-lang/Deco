import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { AlertTriangle, ShieldCheck, Tag, X } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Field, fieldClass, Page } from "@/components/Page";
import { ProductImage } from "@/components/ProductCard";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/lib/auth";
import { useCart } from "@/lib/cart";
import { formatUsd, PAYMENT_METHODS, type PaymentMethodKey } from "@/lib/catalog";
import {
  createOrderInFirestore,
  getAuthHeaders,
  listVisibleFirestoreProducts,
} from "@/lib/firestore.service";
import type { PaymentGatewayConfigStatus, PaymentInvoiceRecord } from "@/lib/payments.types";
import { usePaymentWebSocket } from "@/lib/use-payment-ws";

export function CheckoutPage() {
  const { items, total, ready } = useCart();
  const { user } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [email, setEmail] = useState("");
  const [method, setMethod] = useState<PaymentMethodKey>("USDT");
  const [couponInput, setCouponInput] = useState("");
  const [appliedCoupon, setAppliedCoupon] = useState<{
    code: string;
    unitPriceUsd: number;
    label: string;
  } | null>(null);
  const { rates: wsRates } = usePaymentWebSocket();

  const effectiveTotal = appliedCoupon
    ? Math.round(items.reduce((sum, item) => sum + appliedCoupon.unitPriceUsd * item.quantity, 0) * 100) / 100
    : total;

  useEffect(() => {
    if (user?.email) setEmail((prev) => prev || (user.email ?? ""));
  }, [user]);

  const gatewayQ = useQuery({
    queryKey: ["payments", "config"],
    queryFn: async () => {
      const res = await fetch("/api/payments/config");
      if (!res.ok) throw new Error("Unable to check payment gateway status.");
      const json = (await res.json()) as { ok: true; config: PaymentGatewayConfigStatus };
      return json.config;
    },
  });

  const gateway = gatewayQ.data;
  const awaitingConfig = !gateway || gateway.mode === "awaiting_configuration";
  const isSandboxTest = gateway?.mode === "sandbox_test";
  const selectedMeta = gateway?.supportedMethods.find((m) => m.key === method);
  const selectedMethodDisabled = Boolean(!awaitingConfig && selectedMeta && !selectedMeta.walletConfigured);

  useEffect(() => {
    if (!gateway || gateway.mode === "awaiting_configuration") return;
    if (gateway.activeCurrencies.length > 0 && !gateway.activeCurrencies.includes(method)) {
      setMethod(gateway.activeCurrencies[0]!);
    }
  }, [gateway, method]);

  const applyCoupon = useMutation({
    mutationFn: async () => {
      if (!user) throw new Error("Sign in to apply a coupon code.");
      const cleanCode = couponInput.trim().toUpperCase();
      if (!cleanCode) throw new Error("Enter a coupon code.");
      const headers = await getAuthHeaders();
      const res = await fetch("/api/coupons/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify({ code: cleanCode }),
      });
      const json = (await res.json()) as
        | { ok: true; code: string; unitPriceUsd: number; label: string }
        | { ok: false; error: string };
      if (!res.ok || !json.ok) {
        throw new Error(!json.ok ? json.error : "Invalid coupon code.");
      }
      return json;
    },
    onSuccess: (data) => {
      setAppliedCoupon({ code: data.code, unitPriceUsd: data.unitPriceUsd, label: data.label });
      setCouponInput("");
      toast.success(`Coupon ${data.code} applied.`);
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Could not apply coupon."),
  });

  const order = useMutation({
    mutationFn: async () => {
      if (!user) throw new Error("Sign in to complete checkout.");
      if (awaitingConfig) {
        throw new Error(
          "Live cryptocurrency checkout is awaiting production configuration by the account holder.",
        );
      }
      if (selectedMethodDisabled) {
        throw new Error(`No public receive wallet is configured yet for ${method}.`);
      }
      const headers = await getAuthHeaders();
      const fsProducts = await listVisibleFirestoreProducts().catch(() => []);
      const manualProducts = fsProducts.map((p) => ({
        id: p.id,
        name: p.name,
        type: p.type,
        image_card: p.image_card,
        image_render: p.image_render,
        usd_price: p.usd_price,
        sold_out: p.sold_out,
        upcoming: p.upcoming,
        in_current_shop: p.in_current_shop,
        stock: p.stock,
        source: p.source,
        hidden: Boolean(p.hidden),
      }));

      const res = await fetch("/api/orders/prepare", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify({
          email,
          method,
          items: items.map((i) => ({ id: i.id, quantity: i.quantity })),
          manualProducts,
          couponCode: appliedCoupon?.code ?? "",
        }),
      });
      const prepared = (await res.json()) as
        | {
            ok: true;
            orderNumber: string;
            totalUsd: number;
            lines: {
              product_id: string;
              name: string;
              type: string | null;
              image: string | null;
              unit_price_usd: number;
              quantity: number;
            }[];
            invoice: PaymentInvoiceRecord;
          }
        | { ok: false; error: string };

      if (!res.ok || !prepared.ok) {
        throw new Error(!prepared.ok ? prepared.error : "We couldn't create a payment invoice.");
      }

      const orderId = await createOrderInFirestore({
        userId: user.uid,
        email,
        orderNumber: prepared.orderNumber,
        totalUsd: prepared.totalUsd,
        lines: prepared.lines,
        invoice: prepared.invoice,
      });

      // Bind the Firestore orderId to the server invoice ledger
      await fetch(`/api/payments/invoices/${encodeURIComponent(prepared.invoice.invoiceId)}/link-order`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify({ orderId }),
      }).catch(() => undefined);

      return orderId;
    },
    onSuccess: async (orderId) => {
      // Important: Do NOT clear the customer's cart until payment is independently verified and confirmed.
      await queryClient.invalidateQueries({ queryKey: ["orders"] });
      await navigate({ to: "/orders/$orderId", params: { orderId } });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "We couldn't create your invoice."),
  });

  if (!ready || gatewayQ.isPending) {
    return (
      <div className="mx-auto max-w-5xl px-4 py-10">
        <div className="shimmer h-64 rounded-2xl" />
      </div>
    );
  }

  if (items.length === 0) {
    return (
      <Page title="Checkout">
        <div className="glass rounded-2xl p-10 text-center">
          <p className="text-muted-foreground">Your cart is empty.</p>
          <Button asChild variant="glow" className="mt-5">
            <Link to="/shop">Browse Shop</Link>
          </Button>
        </div>
      </Page>
    );
  }

  return (
    <Page
      title="Checkout"
      intro="Select a supported cryptocurrency and network. Your cart stays preserved until payment is independently verified on-chain."
    >
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <form
          className="glass space-y-5 rounded-2xl p-6"
          onSubmit={(e) => {
            e.preventDefault();
            order.mutate();
          }}
        >
          {awaitingConfig && (
            <div className="flex items-start gap-3 rounded-xl border border-warning/40 bg-warning/10 p-4 text-sm text-warning">
              <AlertTriangle className="mt-0.5 size-5 shrink-0" />
              <div className="space-y-1">
                <p className="font-semibold">Awaiting production configuration</p>
                <p className="text-xs opacity-90">
                  Live mode is enabled without saved public receive wallets yet. Add wallets or switch back to Test
                  Sandbox in Admin → Payments.
                </p>
              </div>
            </div>
          )}

          {!awaitingConfig && !isSandboxTest && (
            <div className="flex items-start gap-2.5 rounded-xl border border-success/35 bg-success/10 p-3.5 text-xs text-success">
              <ShieldCheck className="mt-0.5 size-4 shrink-0" />
              <span>
                Real-time blockchain WebSocket verification active ({gateway.providerLabel}). Your cart will only clear
                after on-chain deposit and timestamp verification confirm your payment.
              </span>
            </div>
          )}

          <Field label="Delivery & order updates email">
            <input
              type="email"
              required
              maxLength={200}
              className={fieldClass}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </Field>

          <div className="space-y-2">
            <span className="block text-sm font-medium text-muted-foreground">Select cryptocurrency & network</span>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
              {PAYMENT_METHODS.map((pm) => {
                const active = method === pm.key;
                const meta = gateway?.supportedMethods.find((m) => m.key === pm.key);
                const liveRate = wsRates[pm.key]?.usdPrice ?? meta?.liveRateUsd ?? null;
                const isStable = pm.key === "USDT" || pm.key === "USDC";
                const estimate =
                  liveRate && liveRate > 0
                    ? `~${(effectiveTotal / liveRate).toFixed(isStable ? 2 : 6)} ${pm.key}`
                    : null;
                const unconfiguredInLive = Boolean(!awaitingConfig && meta && !meta.walletConfigured);

                return (
                  <button
                    key={pm.key}
                    type="button"
                    disabled={unconfiguredInLive}
                    onClick={() => setMethod(pm.key)}
                    className={`rounded-xl border p-3 text-left transition-colors ${
                      unconfiguredInLive
                        ? "cursor-not-allowed border-border/50 bg-background/20 opacity-50"
                        : active
                          ? "border-primary bg-primary/15 shadow-glow"
                          : "border-border bg-background/40 hover:bg-muted/40"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-display text-sm font-semibold">{pm.label}</span>
                      {unconfiguredInLive && <span className="text-[10px] text-muted-foreground">Not set</span>}
                    </div>
                    <div className="text-xs text-muted-foreground">{pm.network}</div>
                    {estimate && !unconfiguredInLive && (
                      <div className="mt-1 font-mono text-[11px] text-foreground/85">{estimate}</div>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          <Button
            type="submit"
            variant="glow"
            size="lg"
            className="w-full"
            disabled={order.isPending || awaitingConfig || selectedMethodDisabled}
          >
            {awaitingConfig
              ? "Awaiting Production Configuration"
              : order.isPending
                ? "Creating invoice…"
                : `Pay ${formatUsd(effectiveTotal)} with ${method}`}
          </Button>
          {isSandboxTest && (
            <p className="text-center text-xs text-muted-foreground">
              Test checkout mode · Simulated payment only (no real crypto transferred).
            </p>
          )}
        </form>

        <aside className="glass self-start rounded-2xl p-5">
          <h2 className="text-lg font-semibold">Order summary</h2>
          <ul className="mt-4 space-y-3">
            {items.map((item) => {
              const originalLine = item.price * item.quantity;
              const lineTotal = appliedCoupon ? appliedCoupon.unitPriceUsd * item.quantity : originalLine;
              return (
                <li key={item.id} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 text-sm">
                  <ProductImage src={item.image} alt={item.name} className="size-11 rounded-lg bg-muted/40 p-1" />
                  <div className="min-w-0">
                    <p className="truncate font-medium">{item.name}</p>
                    <p className="text-xs text-muted-foreground">Qty {item.quantity}</p>
                  </div>
                  <div className="text-right">
                    {appliedCoupon && (
                      <div className="text-[11px] text-muted-foreground line-through">{formatUsd(originalLine)}</div>
                    )}
                    <span className="font-semibold">{formatUsd(lineTotal)}</span>
                  </div>
                </li>
              );
            })}
          </ul>

          <div className="mt-4 border-t border-border pt-4">
            {appliedCoupon ? (
              <div className="flex items-center justify-between gap-2 rounded-xl border border-success/35 bg-success/10 px-3 py-2 text-xs text-success">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 font-semibold">
                    <Tag className="size-3.5 shrink-0" />
                    <span>{appliedCoupon.code}</span>
                  </div>
                  <p className="truncate opacity-90">{appliedCoupon.label}</p>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-7 shrink-0 text-success hover:text-foreground"
                  aria-label="Remove coupon"
                  onClick={() => setAppliedCoupon(null)}
                >
                  <X className="size-3.5" />
                </Button>
              </div>
            ) : (
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-muted-foreground" htmlFor="coupon-input">
                  Coupon code
                </label>
                <div className="flex gap-2">
                  <input
                    id="coupon-input"
                    type="text"
                    maxLength={40}
                    placeholder="Enter code"
                    className={`${fieldClass} uppercase`}
                    value={couponInput}
                    onChange={(e) => setCouponInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        applyCoupon.mutate();
                      }
                    }}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    disabled={applyCoupon.isPending || !couponInput.trim()}
                    onClick={() => applyCoupon.mutate()}
                  >
                    {applyCoupon.isPending ? "Checking…" : "Apply"}
                  </Button>
                </div>
              </div>
            )}
          </div>

          <div className="mt-4 flex items-center justify-between border-t border-border pt-4 font-display text-lg font-bold">
            <span>Total</span>
            <div className="text-right">
              {appliedCoupon && effectiveTotal !== total && (
                <div className="text-xs font-normal text-muted-foreground line-through">{formatUsd(total)}</div>
              )}
              <span>{formatUsd(effectiveTotal)}</span>
            </div>
          </div>
        </aside>
      </div>
    </Page>
  );
}
