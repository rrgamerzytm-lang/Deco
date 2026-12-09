import crypto from "node:crypto";
import { PAYMENT_METHODS, type PaymentMethodKey } from "./catalog";
import type { PaymentGatewayConfigStatus, PaymentGatewayMode } from "./payments.types";
import { getLiveCryptoRateUsd, getLiveRatesSnapshot, getPriceFeedStatus } from "./price-feed.server";
import type { ProviderVerificationSignal } from "./timestamp-verification.server";
import { getMerchantWalletConfig } from "./wallet-config.server";

export type CreateProviderInvoiceInput = {
  orderNumber: string;
  amountUsd: number;
  method: PaymentMethodKey;
  description: string;
};

export type CreatedProviderInvoice = {
  provider: string;
  providerPaymentId: string;
  currency: PaymentMethodKey;
  network: string;
  expectedUsd: number;
  expectedAmount: string;
  payAddress: string;
  payUri: string | null;
  createdAt: string;
  expiresAt: string;
};

export interface CryptoPaymentProvider {
  readonly id: string;
  readonly displayName: string;
  getConfigStatus(): PaymentGatewayConfigStatus;
  createInvoice(input: CreateProviderInvoiceInput): Promise<CreatedProviderInvoice>;
  getPaymentSnapshot(providerPaymentId: string, method: PaymentMethodKey, expectedAmount: number): Promise<ProviderVerificationSignal>;
  verifyWebhook(
    payload: unknown,
    headers: Record<string, string | string[] | undefined>,
  ): {
    valid: boolean;
    reason?: string;
    providerPaymentId?: string;
    orderNumber?: string;
    signal?: Omit<ProviderVerificationSignal, "expectedTicker" | "expectedAmount">;
  };
}

function tickerFor(method: PaymentMethodKey): string {
  return PAYMENT_METHODS.find((m) => m.key === method)!.providerTicker;
}

function networkFor(method: PaymentMethodKey): string {
  return PAYMENT_METHODS.find((m) => m.key === method)!.network;
}

function decimalsFor(method: PaymentMethodKey): number {
  return PAYMENT_METHODS.find((m) => m.key === method)!.decimals;
}

function buildPaymentUri(method: PaymentMethodKey, address: string, amount: number): string {
  switch (method) {
    case "BTC":
      return `bitcoin:${address}?amount=${amount}`;
    case "LTC":
      return `litecoin:${address}?amount=${amount}`;
    case "ETH":
      return `ethereum:${address}?value=${amount}`;
    case "SOL":
      return `solana:${address}?amount=${amount}`;
    case "USDT":
    case "USDC":
      return address;
  }
}

function sortObjectKeys(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(sortObjectKeys);
  const record = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(record).sort()) {
    sorted[key] = sortObjectKeys(record[key]);
  }
  return sorted;
}

export function computeNowPaymentsHmac(payload: unknown, ipnSecret: string): string {
  const sortedPayload = sortObjectKeys(payload);
  const compactJson = JSON.stringify(sortedPayload);
  return crypto.createHmac("sha512", ipnSecret).update(compactJson).digest("hex");
}

export function verifyNowPaymentsSignature(payload: unknown, receivedSigHeader: string | undefined, ipnSecret: string): boolean {
  if (!receivedSigHeader || !ipnSecret) return false;
  const cleanSig = receivedSigHeader.trim().toLowerCase();
  if (!/^[a-f0-9]{128}$/.test(cleanSig)) return false;
  const expected = computeNowPaymentsHmac(payload, ipnSecret);
  const expectedBuf = Buffer.from(expected, "hex");
  const receivedBuf = Buffer.from(cleanSig, "hex");
  if (expectedBuf.length !== receivedBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, receivedBuf);
}

const DEFAULT_INVOICE_WINDOW_MS = 30 * 60 * 1000;

/**
 * Zero-API-key WebSocket & Public Wallet provider:
 * - Uses merchant's configured public receive wallet addresses
 * - Computes live amounts from public Coinbase Exchange WebSocket spot prices
 * - Adds a tiny deterministic micro-discriminator so concurrent invoices remain unique
 * - Verifies deposits directly over blockchain WebSockets & public RPC/explorers
 */
class DirectWebSocketProvider implements CryptoPaymentProvider {
  readonly id = "direct_ws";
  readonly displayName = "Direct Wallets (WebSocket On-Chain)";

  getConfigStatus(): PaymentGatewayConfigStatus {
    const wallets = getMerchantWalletConfig();
    const liveRates = getLiveRatesSnapshot();
    const wsFeed = getPriceFeedStatus();
    const activeCurrencies = PAYMENT_METHODS.map((m) => m.key).filter((k) => Boolean(wallets.addresses[k]));

    const missing: string[] = [];
    if (activeCurrencies.length === 0) {
      missing.push("Configure at least one public receive wallet address in Admin → Payments");
    }
    if (!wallets.liveApproved) {
      missing.push("Enable live wallet checkout approval in Admin → Payments");
    }

    const configured = activeCurrencies.length > 0;
    const mode: PaymentGatewayMode = configured && wallets.liveApproved ? "live" : "awaiting_configuration";

    return {
      provider: this.id,
      providerLabel: this.displayName,
      mode,
      configured,
      liveApproved: wallets.liveApproved,
      missingRequirements: missing,
      activeCurrencies,
      wsPriceFeed: wsFeed,
      supportedMethods: PAYMENT_METHODS.map((m) => ({
        key: m.key,
        label: m.label,
        network: m.network,
        providerTicker: m.providerTicker,
        walletConfigured: Boolean(wallets.addresses[m.key]),
        liveRateUsd: liveRates[m.key]?.usdPrice > 0 ? liveRates[m.key].usdPrice : null,
      })),
    };
  }

  async createInvoice(input: CreateProviderInvoiceInput): Promise<CreatedProviderInvoice> {
    const wallets = getMerchantWalletConfig();
    if (!wallets.liveApproved) {
      throw new Error("Crypto checkout is awaiting production approval in Admin → Payments.");
    }
    const payAddress = wallets.addresses[input.method];
    if (!payAddress) {
      throw new Error(`No public receive address configured yet for ${input.method} (${networkFor(input.method)}).`);
    }

    const rate = await getLiveCryptoRateUsd(input.method);
    const decimals = decimalsFor(input.method);
    const baseCrypto = input.amountUsd / rate.usdPrice;

    // Tiny deterministic discriminator (1 to 99 minimal fractional units) to distinguish concurrent orders cleanly
    const tagHash = crypto.createHash("sha256").update(input.orderNumber).digest();
    const tagSteps = (tagHash.readUInt16BE(0) % 99) + 1;
    const stepUnit = input.method === "USDT" || input.method === "USDC" ? 0.0001 : 10 ** -Math.min(decimals, 6);
    const displayPrecision = input.method === "USDT" || input.method === "USDC" ? 4 : decimals;
    const exactAmount = Number((baseCrypto + tagSteps * stepUnit).toFixed(displayPrecision));

    const createdAtIso = new Date().toISOString();
    const expiresAtIso = new Date(Date.now() + DEFAULT_INVOICE_WINDOW_MS).toISOString();
    const providerPaymentId = `WS-${crypto.randomBytes(6).toString("hex").toUpperCase()}`;

    return {
      provider: this.id,
      providerPaymentId,
      currency: input.method,
      network: networkFor(input.method),
      expectedUsd: Number(input.amountUsd.toFixed(2)),
      expectedAmount: `${exactAmount} ${input.method}`,
      payAddress,
      payUri: buildPaymentUri(input.method, payAddress, exactAmount),
      createdAt: createdAtIso,
      expiresAt: expiresAtIso,
    };
  }

  async getPaymentSnapshot(): Promise<ProviderVerificationSignal> {
    // Direct on-chain mode relies purely on authoritative blockchain explorers/WebSockets, not a custodial API
    return {
      found: false,
      providerStatus: "waiting",
      payAddress: null,
      payCurrencyTicker: null,
      expectedTicker: "",
      expectedAmount: 0,
      actuallyPaid: null,
      txId: null,
      providerCreatedAt: null,
      providerUpdatedAt: null,
    };
  }

  verifyWebhook() {
    return {
      valid: false,
      reason: "Direct WebSocket mode uses direct blockchain subscriptions rather than third-party IPN webhooks.",
    };
  }
}

/**
 * Admin-only Sandbox Test Mode:
 * Allows testing the end-to-end checkout, invoice simulation, order confirmation,
 * owner wallet balance, and withdrawal flow without real funds or fake mainnet addresses.
 */
class SandboxTestProvider implements CryptoPaymentProvider {
  readonly id = "sandbox_test";
  readonly displayName = "Admin Test Sandbox (No real crypto)";

  getConfigStatus(): PaymentGatewayConfigStatus {
    const wallets = getMerchantWalletConfig();
    const liveRates = getLiveRatesSnapshot();
    const wsFeed = getPriceFeedStatus();
    return {
      provider: this.id,
      providerLabel: this.displayName,
      mode: "sandbox_test",
      configured: true,
      liveApproved: wallets.liveApproved,
      missingRequirements: [],
      activeCurrencies: PAYMENT_METHODS.map((m) => m.key),
      wsPriceFeed: wsFeed,
      supportedMethods: PAYMENT_METHODS.map((m) => ({
        key: m.key,
        label: m.label,
        network: m.network,
        providerTicker: m.providerTicker,
        walletConfigured: true,
        liveRateUsd: liveRates[m.key]?.usdPrice > 0 ? liveRates[m.key].usdPrice : null,
      })),
    };
  }

  async createInvoice(input: CreateProviderInvoiceInput): Promise<CreatedProviderInvoice> {
    const wallets = getMerchantWalletConfig();
    if (wallets.checkoutMode !== "sandbox_test") {
      throw new Error("Admin Test Sandbox is disabled.");
    }
    const rate = await getLiveCryptoRateUsd(input.method);
    const decimals = decimalsFor(input.method);
    const displayPrecision = input.method === "USDT" || input.method === "USDC" ? 4 : decimals;
    const exactAmount = Number((input.amountUsd / rate.usdPrice).toFixed(displayPrecision));
    const createdAtIso = new Date().toISOString();
    const expiresAtIso = new Date(Date.now() + DEFAULT_INVOICE_WINDOW_MS).toISOString();

    return {
      provider: this.id,
      providerPaymentId: `TEST-${crypto.randomBytes(6).toString("hex").toUpperCase()}`,
      currency: input.method,
      network: networkFor(input.method),
      expectedUsd: Number(input.amountUsd.toFixed(2)),
      expectedAmount: `${exactAmount} ${input.method}`,
      payAddress: "SANDBOX-TEST-ONLY (No real crypto)",
      payUri: null,
      createdAt: createdAtIso,
      expiresAt: expiresAtIso,
    };
  }

  async getPaymentSnapshot(): Promise<ProviderVerificationSignal> {
    return {
      found: false,
      providerStatus: "waiting",
      payAddress: null,
      payCurrencyTicker: null,
      expectedTicker: "",
      expectedAmount: 0,
      actuallyPaid: null,
      txId: null,
      providerCreatedAt: null,
      providerUpdatedAt: null,
    };
  }

  verifyWebhook() {
    return {
      valid: false,
      reason: "Admin Test Sandbox does not process live webhooks.",
    };
  }
}

class NowPaymentsProvider implements CryptoPaymentProvider {
  readonly id = "nowpayments";
  readonly displayName = "NOWPayments";

  private getEnv() {
    const apiKey = process.env["NOWPAYMENTS_API_KEY"]?.trim() ?? "";
    const ipnSecret = process.env["NOWPAYMENTS_IPN_SECRET"]?.trim() ?? "";
    const liveApproved = process.env["PAYMENT_LIVE_APPROVED"] === "true";
    const sandbox = process.env["NOWPAYMENTS_SANDBOX"] === "true";
    const appUrl = process.env["APP_URL"]?.trim() ?? "";
    const baseUrl = sandbox ? "https://api-sandbox.nowpayments.io/v1" : "https://api.nowpayments.io/v1";
    return { apiKey, ipnSecret, liveApproved, sandbox, appUrl, baseUrl };
  }

  getConfigStatus(): PaymentGatewayConfigStatus {
    const { apiKey, ipnSecret, liveApproved, sandbox } = this.getEnv();
    const liveRates = getLiveRatesSnapshot();
    const wsFeed = getPriceFeedStatus();
    const missing: string[] = [];
    if (!apiKey) missing.push("NOWPAYMENTS_API_KEY");
    if (!ipnSecret) missing.push("NOWPAYMENTS_IPN_SECRET");
    if (!liveApproved) missing.push("PAYMENT_LIVE_APPROVED=true");

    const configured = Boolean(apiKey && ipnSecret);
    const mode: PaymentGatewayMode =
      configured && liveApproved ? (sandbox ? "sandbox" : "live") : "awaiting_configuration";

    return {
      provider: this.id,
      providerLabel: this.displayName,
      mode,
      configured,
      liveApproved,
      missingRequirements: missing,
      activeCurrencies: configured ? PAYMENT_METHODS.map((m) => m.key) : [],
      wsPriceFeed: wsFeed,
      supportedMethods: PAYMENT_METHODS.map((m) => ({
        key: m.key,
        label: m.label,
        network: m.network,
        providerTicker: m.providerTicker,
        walletConfigured: configured,
        liveRateUsd: liveRates[m.key]?.usdPrice > 0 ? liveRates[m.key].usdPrice : null,
      })),
    };
  }

  private assertLiveReady() {
    const status = this.getConfigStatus();
    if (status.mode === "awaiting_configuration") {
      throw new Error(
        `Payment gateway is awaiting production configuration (${status.missingRequirements.join(", ")} required).`,
      );
    }
  }

  async createInvoice(input: CreateProviderInvoiceInput): Promise<CreatedProviderInvoice> {
    this.assertLiveReady();
    const { apiKey, appUrl, baseUrl } = this.getEnv();
    const ticker = tickerFor(input.method);

    const body: Record<string, unknown> = {
      price_amount: Number(input.amountUsd.toFixed(2)),
      price_currency: "usd",
      pay_currency: ticker,
      order_id: input.orderNumber,
      order_description: input.description.slice(0, 200),
    };
    if (appUrl.startsWith("https://")) {
      body["ipn_callback_url"] = `${appUrl.replace(/\/$/, "")}/api/webhooks/payments/nowpayments`;
    }

    const res = await fetch(`${baseUrl}/payment`, {
      method: "POST",
      headers: {
        "x-api-key": apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });

    const data = (await res.json().catch(() => null)) as {
      payment_id?: string | number;
      pay_address?: string;
      pay_amount?: number;
      created_at?: string;
      expiration_estimate_date?: string;
      valid_until?: string;
      message?: string;
    } | null;

    if (!res.ok || !data?.payment_id || !data.pay_address || data.pay_amount == null) {
      throw new Error(data?.message || `Provider invoice creation failed (HTTP ${res.status}).`);
    }

    const createdAtIso =
      data.created_at && !Number.isNaN(Date.parse(data.created_at))
        ? new Date(data.created_at).toISOString()
        : new Date().toISOString();

    const expiryCandidate = data.valid_until || data.expiration_estimate_date;
    const expiresAtIso =
      expiryCandidate && !Number.isNaN(Date.parse(expiryCandidate))
        ? new Date(expiryCandidate).toISOString()
        : new Date(Date.parse(createdAtIso) + DEFAULT_INVOICE_WINDOW_MS).toISOString();

    return {
      provider: this.id,
      providerPaymentId: String(data.payment_id),
      currency: input.method,
      network: networkFor(input.method),
      expectedUsd: Number(input.amountUsd.toFixed(2)),
      expectedAmount: `${data.pay_amount} ${input.method}`,
      payAddress: data.pay_address,
      payUri: buildPaymentUri(input.method, data.pay_address, Number(data.pay_amount)),
      createdAt: createdAtIso,
      expiresAt: expiresAtIso,
    };
  }

  async createPayout(params: {
    address: string;
    currency: PaymentMethodKey;
    amount: number;
    uniqueExternalId: string;
  }): Promise<{ payoutId: string; status: string }> {
    this.assertLiveReady();
    const { apiKey, appUrl, baseUrl } = this.getEnv();
    const jwt = process.env["NOWPAYMENTS_JWT"]?.trim() ?? "";

    const headers: Record<string, string> = {
      "x-api-key": apiKey,
      "Content-Type": "application/json",
    };
    if (jwt) {
      headers["Authorization"] = `Bearer ${jwt}`;
    }

    const withdrawalEntry: Record<string, unknown> = {
      address: params.address,
      currency: tickerFor(params.currency),
      amount: params.amount,
      unique_external_id: params.uniqueExternalId,
    };
    if (appUrl.startsWith("https://")) {
      withdrawalEntry["ipn_callback_url"] = `${appUrl.replace(/\/$/, "")}/api/webhooks/payments/nowpayments`;
    }

    const res = await fetch(`${baseUrl}/payout`, {
      method: "POST",
      headers,
      body: JSON.stringify({ withdrawals: [withdrawalEntry] }),
    });

    const data = (await res.json().catch(() => null)) as {
      id?: string | number;
      withdrawals?: Array<{ id?: string | number; status?: string }>;
      message?: string;
    } | null;

    if (!res.ok) {
      throw new Error(data?.message || `NOWPayments payout request failed (HTTP ${res.status}).`);
    }

    const first = data?.withdrawals?.[0];
    const payoutId = String(first?.id ?? data?.id ?? params.uniqueExternalId);
    const status = String(first?.status ?? "CREATING");
    return { payoutId, status };
  }

  async getPaymentSnapshot(
    providerPaymentId: string,
    method: PaymentMethodKey,
    expectedAmount: number,
  ): Promise<ProviderVerificationSignal> {
    this.assertLiveReady();
    const { apiKey, baseUrl } = this.getEnv();
    const expectedTicker = tickerFor(method);

    const res = await fetch(`${baseUrl}/payment/${encodeURIComponent(providerPaymentId)}`, {
      headers: { "x-api-key": apiKey },
    });

    if (!res.ok) {
      return {
        found: false,
        providerStatus: "unknown",
        payAddress: null,
        payCurrencyTicker: null,
        expectedTicker,
        expectedAmount,
        actuallyPaid: null,
        txId: null,
        providerCreatedAt: null,
        providerUpdatedAt: null,
      };
    }

    const d = (await res.json()) as {
      payment_status?: string;
      pay_address?: string;
      pay_currency?: string;
      actually_paid?: number;
      payin_hash?: string | null;
      created_at?: string;
      updated_at?: string;
    };

    return {
      found: true,
      providerStatus: String(d.payment_status ?? "waiting"),
      payAddress: d.pay_address ?? null,
      payCurrencyTicker: d.pay_currency ?? null,
      expectedTicker,
      expectedAmount,
      actuallyPaid: d.actually_paid != null ? Number(d.actually_paid) : null,
      txId: d.payin_hash ? String(d.payin_hash) : null,
      providerCreatedAt: d.created_at ?? null,
      providerUpdatedAt: d.updated_at ?? null,
    };
  }

  verifyWebhook(payload: unknown, headers: Record<string, string | string[] | undefined>) {
    const { ipnSecret, liveApproved } = this.getEnv();
    if (!ipnSecret || !liveApproved) {
      return { valid: false, reason: "Payment webhook handler is awaiting production configuration." };
    }
    const rawHeader = headers["x-nowpayments-sig"];
    const sig = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
    if (!verifyNowPaymentsSignature(payload, sig, ipnSecret)) {
      return { valid: false, reason: "Invalid or missing x-nowpayments-sig HMAC-SHA512 signature." };
    }
    if (!payload || typeof payload !== "object") {
      return { valid: false, reason: "Malformed IPN payload." };
    }
    const d = payload as Record<string, unknown>;
    const providerPaymentId = d["payment_id"] != null ? String(d["payment_id"]) : "";
    const orderNumber = d["order_id"] != null ? String(d["order_id"]) : "";
    if (!providerPaymentId) {
      return { valid: false, reason: "Missing payment_id in IPN payload." };
    }

    return {
      valid: true,
      providerPaymentId,
      orderNumber,
      signal: {
        found: true,
        providerStatus: String(d["payment_status"] ?? "waiting"),
        payAddress: d["pay_address"] ? String(d["pay_address"]) : null,
        payCurrencyTicker: d["pay_currency"] ? String(d["pay_currency"]) : null,
        actuallyPaid: d["actually_paid"] != null ? Number(d["actually_paid"]) : null,
        txId: d["payin_hash"] ? String(d["payin_hash"]) : null,
        providerCreatedAt: d["created_at"] ? String(d["created_at"]) : null,
        providerUpdatedAt: d["updated_at"] ? String(d["updated_at"]) : null,
      },
    };
  }
}

const directWsProvider = new DirectWebSocketProvider();
const sandboxTestProvider = new SandboxTestProvider();
const nowPaymentsProvider = new NowPaymentsProvider();

const providers: Record<string, CryptoPaymentProvider> = {
  direct_ws: directWsProvider,
  sandbox_test: sandboxTestProvider,
  nowpayments: nowPaymentsProvider,
};

export function getPaymentProvider(): CryptoPaymentProvider {
  const configuredName = (process.env["PAYMENT_PROVIDER"]?.trim() || "direct_ws").toLowerCase();
  if (configuredName === "nowpayments") {
    return nowPaymentsProvider;
  }
  const walletCfg = getMerchantWalletConfig();
  if (walletCfg.checkoutMode === "sandbox_test") {
    return sandboxTestProvider;
  }
  return providers[configuredName] ?? directWsProvider;
}

export async function executeNowPaymentsPayout(params: {
  address: string;
  currency: PaymentMethodKey;
  amount: number;
  uniqueExternalId: string;
}): Promise<{ payoutId: string; status: string }> {
  return await nowPaymentsProvider.createPayout(params);
}

export function getPaymentSystemStatus(): PaymentGatewayConfigStatus {
  return getPaymentProvider().getConfigStatus();
}
