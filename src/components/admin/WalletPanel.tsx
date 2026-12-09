import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, CheckCircle2, Clock, Copy, FlaskConical, RefreshCw, ShieldAlert, Wallet } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { formatUsd, type PaymentMethodKey } from "@/lib/catalog";
import { getAuthHeaders } from "@/lib/firestore.service";
import { formatDateTime } from "@/lib/format";
import type {
  CurrencyBalanceSummary,
  LiveRateEntry,
  MerchantWalletConfig,
  PaymentGatewayConfigStatus,
  WithdrawalRecord,
} from "@/lib/payments.types";
import { fieldClass, PanelState } from "./ui";

const WITHDRAW_PLACEHOLDERS: Record<PaymentMethodKey, string> = {
  USDT: "T... (Tron TRC-20 destination address)",
  BTC: "bc1... or 1.../3... (Bitcoin destination address)",
  ETH: "0x... (Ethereum destination address)",
  LTC: "ltc1... or L.../M... (Litecoin destination address)",
  SOL: "Solana base58 destination address",
  USDC: "0x... (Ethereum ERC-20 destination address)",
};

function withdrawalStatusText(status: WithdrawalRecord["status"]): string {
  switch (status) {
    case "completed":
      return "Completed";
    case "processing":
      return "Processing";
    case "pending":
      return "Pending";
    case "failed":
      return "Failed";
  }
}

function withdrawalStatusClass(status: WithdrawalRecord["status"]): string {
  switch (status) {
    case "completed":
      return "text-success";
    case "processing":
    case "pending":
      return "text-warning";
    case "failed":
      return "text-destructive";
  }
}

export function WalletPanel() {
  const queryClient = useQueryClient();
  const [scopeOverride, setScopeOverride] = useState<"live" | "test" | null>(null);
  const [selectedCoin, setSelectedCoin] = useState<PaymentMethodKey>("USDT");
  const [amountInput, setAmountInput] = useState("");
  const [destinationAddress, setDestinationAddress] = useState("");
  const [addressTouched, setAddressTouched] = useState(false);

  const walletQ = useQuery({
    queryKey: ["admin", "wallet", scopeOverride ?? "auto"],
    queryFn: async () => {
      const headers = await getAuthHeaders();
      const qs = scopeOverride ? `?scope=${scopeOverride}` : "";
      const res = await fetch(`/api/admin/wallet${qs}`, { headers });
      if (!res.ok) throw new Error("Unable to load owner wallet balances.");
      return (await res.json()) as {
        ok: true;
        scope: "live" | "test";
        config: PaymentGatewayConfigStatus;
        walletConfig: MerchantWalletConfig;
        balances: CurrencyBalanceSummary[];
        withdrawals: WithdrawalRecord[];
        rates: Record<PaymentMethodKey, LiveRateEntry>;
      };
    },
  });

  const data = walletQ.data;
  const activeScope = scopeOverride ?? data?.scope ?? "live";
  const balances = data?.balances ?? [];
  const withdrawals = data?.withdrawals ?? [];
  const activeBalance = useMemo(
    () => balances.find((b) => b.currency === selectedCoin) ?? null,
    [balances, selectedCoin],
  );

  // Pre-fill saved public receive address for the selected coin when user hasn't typed a custom one
  useEffect(() => {
    if (addressTouched) return;
    const saved = data?.walletConfig?.addresses?.[selectedCoin] ?? "";
    setDestinationAddress(saved);
  }, [data?.walletConfig, selectedCoin, addressTouched]);

  // Auto-select first coin with a positive available balance if current has 0
  useEffect(() => {
    if (balances.length === 0) return;
    const cur = balances.find((b) => b.currency === selectedCoin);
    if (cur && cur.availableBalance > 0) return;
    const withFunds = balances.find((b) => b.availableBalance > 0);
    if (withFunds) {
      setSelectedCoin(withFunds.currency);
    }
  }, [balances, selectedCoin]);

  const withdrawMut = useMutation({
    mutationFn: async () => {
      const headers = await getAuthHeaders();
      const numericAmount = Number.parseFloat(amountInput);
      if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
        throw new Error("Enter a withdrawal amount greater than zero.");
      }
      const res = await fetch("/api/admin/wallet/withdraw", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify({
          currency: selectedCoin,
          amountCrypto: numericAmount,
          destinationAddress: destinationAddress.trim(),
          scope: activeScope,
        }),
      });
      const json = (await res.json()) as
        | { ok: true; withdrawal: WithdrawalRecord; balances: CurrencyBalanceSummary[] }
        | { ok: false; error: string };
      if (!res.ok || !json.ok) {
        throw new Error(!json.ok ? json.error : "Withdrawal request failed.");
      }
      return json.withdrawal;
    },
    onSuccess: async (w) => {
      setAmountInput("");
      toast.success(
        w.isTest
          ? `Test withdrawal recorded: ${w.amountCrypto} ${w.currency}`
          : `Withdrawal ${w.status}: ${w.amountCrypto} ${w.currency}`,
      );
      await queryClient.invalidateQueries({ queryKey: ["admin", "wallet"] });
      await queryClient.invalidateQueries({ queryKey: ["admin", "payments"] });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not process withdrawal."),
  });

  const totalAvailableUsd = useMemo(
    () => Math.round(balances.reduce((sum, b) => sum + b.availableUsd, 0) * 100) / 100,
    [balances],
  );
  const totalConfirmedCountUsd = useMemo(() => {
    const rates = data?.rates;
    if (!rates) return 0;
    return (
      Math.round(
        balances.reduce((sum, b) => sum + b.confirmedTotal * (rates[b.currency]?.usdPrice ?? 0), 0) * 100,
      ) / 100
    );
  }, [balances, data?.rates]);
  const totalWithdrawnUsd = useMemo(() => {
    return (
      Math.round(
        withdrawals.filter((w) => w.status === "completed").reduce((s, w) => s + w.amountUsdAtRequest, 0) * 100,
      ) / 100
    );
  }, [withdrawals]);

  const selectedRate = data?.rates?.[selectedCoin]?.usdPrice ?? 0;
  const parsedDraftAmount = Number.parseFloat(amountInput);
  const draftUsdPreview =
    Number.isFinite(parsedDraftAmount) && parsedDraftAmount > 0 && selectedRate > 0
      ? Math.round(parsedDraftAmount * selectedRate * 100) / 100
      : 0;

  return (
    <div className="space-y-6">
      <section className="glass rounded-2xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Wallet className="size-5 text-primary-glow" />
              <h2 className="text-lg font-semibold">Owner Wallet & Withdrawals</h2>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              {activeScope === "test"
                ? "Viewing Admin Test Sandbox ledger (simulated orders & payouts only — no real crypto)."
                : data?.config.provider === "nowpayments"
                  ? "Custodial payout mode active — withdraw confirmed store revenue to any external address via NOWPayments."
                  : "Direct Wallet settlement ledger — incoming customer payments go straight to your saved public receive addresses."}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <div className="inline-flex rounded-lg border border-border bg-background/60 p-1">
              <button
                type="button"
                onClick={() => setScopeOverride("live")}
                className={`whitespace-nowrap shrink-0 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  activeScope === "live"
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                Live Balance
              </button>
              <button
                type="button"
                onClick={() => setScopeOverride("test")}
                className={`whitespace-nowrap shrink-0 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  activeScope === "test"
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                Test Sandbox
              </button>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={walletQ.isFetching}
              onClick={() => void walletQ.refetch()}
              className="whitespace-nowrap shrink-0"
            >
              <RefreshCw className={walletQ.isFetching ? "animate-spin" : ""} />
              Refresh
            </Button>
          </div>
        </div>

        {activeScope === "test" && (
          <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-warning/35 bg-warning/10 p-3 text-xs text-warning">
            <FlaskConical className="mt-0.5 size-4 shrink-0" />
            <span>
              Test Sandbox ledger is isolated from live store revenue. Confirm test orders on the order page to credit
              your test balance, then withdraw here to verify the full SellAuth-style flow.
            </span>
          </div>
        )}
      </section>

      <PanelState loading={walletQ.isPending} error={walletQ.isError} empty={false}>
        <dl className="grid gap-3 sm:grid-cols-3">
          <div className="glass rounded-2xl p-5">
            <dt className="text-xs text-muted-foreground">Available to Withdraw</dt>
            <dd className="mt-1 font-mono text-2xl font-bold tabular-nums">{formatUsd(totalAvailableUsd)}</dd>
          </div>
          <div className="glass rounded-2xl p-5">
            <dt className="text-xs text-muted-foreground">Total Confirmed Volume</dt>
            <dd className="mt-1 font-mono text-2xl font-bold tabular-nums">{formatUsd(totalConfirmedCountUsd)}</dd>
          </div>
          <div className="glass rounded-2xl p-5">
            <dt className="text-xs text-muted-foreground">Total Withdrawn</dt>
            <dd className="mt-1 font-mono text-2xl font-bold tabular-nums">{formatUsd(totalWithdrawnUsd)}</dd>
          </div>
        </dl>

        <div className="grid gap-6 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
          <section className="glass space-y-4 rounded-2xl p-5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-semibold">Balances by Currency</h3>
              <span className="text-xs text-muted-foreground">Select a currency to withdraw</span>
            </div>

            <div className="grid gap-2.5 sm:grid-cols-2">
              {balances.map((b) => {
                const isSelected = selectedCoin === b.currency;
                return (
                  <button
                    key={b.currency}
                    type="button"
                    onClick={() => {
                      setSelectedCoin(b.currency);
                      setAddressTouched(false);
                    }}
                    className={`rounded-xl border p-3.5 text-left transition-colors ${
                      isSelected
                        ? "border-primary bg-primary/15 shadow-glow"
                        : "border-border bg-background/40 hover:bg-muted/35"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-display text-sm font-semibold">{b.label}</span>
                      <span className="font-mono text-xs text-muted-foreground tabular-nums">
                        {formatUsd(b.availableUsd)}
                      </span>
                    </div>
                    <div className="mt-0.5 text-xs text-muted-foreground">{b.network}</div>
                    <div className="mt-2 font-mono text-base font-bold tabular-nums">
                      {b.availableBalance} {b.currency}
                    </div>
                    <div className="mt-1 flex items-center gap-2 text-[11px] text-muted-foreground font-mono tabular-nums">
                      <span>In: {b.confirmedTotal}</span>
                      <span aria-hidden="true">·</span>
                      <span>Out: {b.withdrawnTotal}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </section>

          <section className="glass space-y-4 rounded-2xl p-5 self-start">
            <div>
              <h3 className="font-semibold">Withdraw {selectedCoin}</h3>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {activeBalance
                  ? `Available: ${activeBalance.availableBalance} ${selectedCoin} (${formatUsd(activeBalance.availableUsd)})`
                  : "Select a currency"}
              </p>
            </div>

            <form
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                withdrawMut.mutate();
              }}
            >
              <label className="block text-sm">
                <span className="mb-1 block text-xs text-muted-foreground">Currency & network</span>
                <select
                  className={fieldClass}
                  value={selectedCoin}
                  onChange={(e) => {
                    setSelectedCoin(e.target.value as PaymentMethodKey);
                    setAddressTouched(false);
                  }}
                >
                  {balances.map((b) => (
                    <option key={b.currency} value={b.currency}>
                      {b.label} ({b.network}) — {b.availableBalance} {b.currency}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block text-sm">
                <span className="mb-1 block text-xs text-muted-foreground">Destination public address</span>
                <input
                  type="text"
                  required
                  maxLength={128}
                  className={`${fieldClass} font-mono text-xs`}
                  placeholder={WITHDRAW_PLACEHOLDERS[selectedCoin]}
                  value={destinationAddress}
                  onChange={(e) => {
                    setAddressTouched(true);
                    setDestinationAddress(e.target.value);
                  }}
                />
              </label>

              <div className="space-y-1">
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <label htmlFor="withdraw-amount">Amount ({selectedCoin})</label>
                  {draftUsdPreview > 0 && <span className="font-mono tabular-nums">~{formatUsd(draftUsdPreview)}</span>}
                </div>
                <div className="flex gap-2">
                  <input
                    id="withdraw-amount"
                    type="number"
                    step="any"
                    min="0.00000001"
                    required
                    className={`${fieldClass} font-mono tabular-nums`}
                    placeholder="0.00"
                    value={amountInput}
                    onChange={(e) => setAmountInput(e.target.value)}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    className="whitespace-nowrap shrink-0"
                    disabled={!activeBalance || activeBalance.availableBalance <= 0}
                    onClick={() => {
                      if (activeBalance) setAmountInput(String(activeBalance.availableBalance));
                    }}
                  >
                    Max
                  </Button>
                </div>
              </div>

              <Button
                type="submit"
                variant="glow"
                className="w-full whitespace-nowrap shrink-0"
                disabled={
                  withdrawMut.isPending ||
                  !activeBalance ||
                  activeBalance.availableBalance <= 0 ||
                  !destinationAddress.trim() ||
                  !amountInput.trim()
                }
              >
                <ArrowUpRight className="size-4" />
                {withdrawMut.isPending
                  ? "Processing withdrawal…"
                  : activeScope === "test"
                    ? `Withdraw Test ${selectedCoin}`
                    : `Withdraw ${selectedCoin}`}
              </Button>
            </form>
          </section>
        </div>

        <section className="glass rounded-2xl p-5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-semibold">Withdrawal History</h3>
            <span className="text-xs text-muted-foreground font-mono tabular-nums">
              {withdrawals.length} {withdrawals.length === 1 ? "record" : "records"}
            </span>
          </div>

          {withdrawals.length === 0 ? (
            <div className="mt-4 rounded-xl border border-border bg-muted/15 p-6 text-center text-sm text-muted-foreground">
              No withdrawals recorded in the {activeScope === "test" ? "Test Sandbox" : "Live"} ledger yet.
            </div>
          ) : (
            <ul className="mt-4 divide-y divide-border text-sm">
              {withdrawals.map((w) => (
                <li key={w.withdrawalId} className="grid gap-3 py-3.5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-mono font-semibold text-foreground">{w.withdrawalId}</span>
                      <span aria-hidden="true" className="text-muted-foreground">·</span>
                      <span className={`inline-flex items-center gap-1 font-medium ${withdrawalStatusClass(w.status)}`}>
                        {w.status === "completed" ? (
                          <CheckCircle2 className="size-3.5" />
                        ) : w.status === "failed" ? (
                          <ShieldAlert className="size-3.5" />
                        ) : (
                          <Clock className="size-3.5" />
                        )}
                        {withdrawalStatusText(w.status)}
                      </span>
                      {w.isTest && (
                        <>
                          <span aria-hidden="true" className="text-muted-foreground">·</span>
                          <span className="text-warning font-medium">Sandbox Test</span>
                        </>
                      )}
                      <span aria-hidden="true" className="text-muted-foreground">·</span>
                      <span className="font-mono text-muted-foreground tabular-nums">{formatDateTime(w.createdAt)}</span>
                    </div>

                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                      <span className="truncate font-mono">To: {w.destinationAddress}</span>
                      <button
                        type="button"
                        aria-label="Copy destination address"
                        className="shrink-0 text-muted-foreground hover:text-foreground"
                        onClick={() => {
                          void navigator.clipboard.writeText(w.destinationAddress);
                          toast.success("Copied destination address.");
                        }}
                      >
                        <Copy className="size-3.5" />
                      </button>
                    </div>

                    {(w.txId || w.providerPayoutId || w.note) && (
                      <p className="truncate text-xs text-muted-foreground">
                        {w.txId ? `Tx: ${w.txId}` : w.providerPayoutId ? `Payout #${w.providerPayoutId}` : w.note}
                      </p>
                    )}
                  </div>

                  <div className="text-left sm:text-right font-mono tabular-nums">
                    <div className="font-semibold text-foreground">
                      {w.amountCrypto} {w.currency}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {formatUsd(w.amountUsdAtRequest)} · {w.network}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </PanelState>
    </div>
  );
}
