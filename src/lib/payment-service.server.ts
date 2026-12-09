import crypto from "node:crypto";
import { findMatchingIncomingTransfer, lookupBlockchainTransaction, normalizeAndValidateTxId } from "./blockchain.server";
import { PAYMENT_METHODS, type PaymentMethodKey } from "./catalog";
import { listWithdrawalsSnapshot, makeInvoiceId, makeWithdrawalId, withLedgerLock } from "./payment-ledger.server";
import { executeNowPaymentsPayout, getPaymentProvider, getPaymentSystemStatus } from "./payments.server";
import type {
  CurrencyBalanceSummary,
  PaymentAuditLogRecord,
  PaymentInvoiceRecord,
  WithdrawalRecord,
} from "./payments.types";
import { getLiveRatesSnapshot } from "./price-feed.server";
import { evaluatePaymentVerification, type ProviderVerificationSignal } from "./timestamp-verification.server";
import { validatePublicReceiveAddress } from "./wallet-config.server";
import { syncBlockchainSubscriptions } from "./ws-blockchain-monitor.server";
import { broadcastInvoiceUpdate } from "./ws-hub.server";

async function runVerificationPass(params: {
  invoice: PaymentInvoiceRecord;
  actor: string;
  overrideSignal?: ProviderVerificationSignal | null;
  candidateTxId?: string | null;
}): Promise<{ invoice: PaymentInvoiceRecord; duplicateRejected?: string }> {
  const { invoice, actor, overrideSignal, candidateTxId } = params;
  if (invoice.isTest || invoice.provider === "sandbox_test") {
    return { invoice };
  }
  const provider = getPaymentProvider();
  const numericExpected = Number(invoice.expectedAmount.split(" ")[0] ?? 0);

  // Pull authoritative provider status unless webhook already supplied a verified signal
  let providerSignal: ProviderVerificationSignal | null = overrideSignal ?? null;
  if (!providerSignal && provider.id !== "direct_ws" && provider.getConfigStatus().mode !== "awaiting_configuration") {
    providerSignal = await provider
      .getPaymentSnapshot(invoice.providerPaymentId, invoice.currency, numericExpected)
      .catch(() => null);
  }

  let effectiveTxId = candidateTxId || providerSignal?.txId || invoice.txId;
  let discoveredAmount: number | null = null;

  // In Direct WebSocket mode (or when no txId is submitted yet), auto-discover incoming matching transfers on-chain
  if (!effectiveTxId && (invoice.status === "pending" || invoice.status === "confirming")) {
    const usedTxIds = await withLedgerLock((ledger) => new Set(Object.keys(ledger.txIndex)));
    const discovered = await findMatchingIncomingTransfer({
      currency: invoice.currency,
      expectedAddress: invoice.payAddress,
      expectedAmount: numericExpected,
      createdAtIso: invoice.createdAt,
      usedTxIds,
    }).catch(() => null);
    if (discovered) {
      effectiveTxId = discovered.txId;
      discoveredAmount = discovered.amountReceived;
    }
  }

  const blockchain =
    effectiveTxId != null
      ? await lookupBlockchainTransaction({
          currency: invoice.currency,
          txId: effectiveTxId,
          expectedAddress: invoice.payAddress,
        })
      : null;

  if (blockchain && blockchain.amountReceived == null && discoveredAmount != null) {
    blockchain.amountReceived = discoveredAmount;
  }

  const outcome = await withLedgerLock(async (ledger, helpers) => {
    const current = ledger.invoices[invoice.invoiceId] ?? invoice;
    const nowUtcIso = new Date().toISOString();

    // Terminal state guard: never silently overwrite already confirmed or reviewed rejected invoices
    if (current.status === "confirmed") {
      return { invoice: current, auditLog: null as PaymentAuditLogRecord | null };
    }
    if (current.status === "rejected" && current.reviewedBy) {
      return { invoice: current, auditLog: null as PaymentAuditLogRecord | null };
    }

    let duplicateInvoiceId: string | null = null;
    if (effectiveTxId) {
      const bind = helpers.bindTxId(current.invoiceId, effectiveTxId);
      if (!bind.ok) {
        duplicateInvoiceId = bind.existingInvoiceId;
      }
    }

    const evaluation = evaluatePaymentVerification({
      invoice: current,
      nowUtcIso,
      duplicateInvoiceId,
      txId: effectiveTxId,
      providerSignal,
      blockchain,
    });

    if (duplicateInvoiceId && duplicateInvoiceId !== current.invoiceId) {
      const audit = helpers.appendAudit({
        invoiceId: current.invoiceId,
        orderNumber: current.orderNumber,
        action: "duplicate_tx_rejected",
        actor,
        statusAfter: current.status,
        txId: effectiveTxId,
        note: evaluation.reason,
        details: { conflictingInvoiceId: duplicateInvoiceId },
      });
      return { invoice: current, duplicateRejected: evaluation.reason, auditLog: audit };
    }

    const updated: PaymentInvoiceRecord = {
      ...current,
      txId: effectiveTxId ?? current.txId,
      status: evaluation.nextStatus,
      transactionTimestamp: evaluation.transactionTimestamp,
      firstSeenAt: evaluation.firstSeenAt,
      verifiedAt: evaluation.verifiedAt,
      confirmedAt: evaluation.confirmedAt,
      receivedAmount: evaluation.receivedAmount,
      blockchainConfirmations: evaluation.blockchainConfirmations,
      blockchainSource: evaluation.blockchainSource,
      verificationReason: evaluation.reason,
      reviewRequired: evaluation.reviewRequired,
      updatedAt: nowUtcIso,
    };

    ledger.invoices[current.invoiceId] = updated;
    helpers.markDirty();
    const audit = helpers.appendAudit({
      invoiceId: updated.invoiceId,
      orderNumber: updated.orderNumber,
      action: evaluation.auditAction,
      actor,
      statusAfter: updated.status,
      txId: updated.txId,
      note: evaluation.reason,
      details: {
        createdAt: updated.createdAt,
        expiresAt: updated.expiresAt,
        transactionTimestamp: updated.transactionTimestamp,
        firstSeenAt: updated.firstSeenAt,
        verifiedAt: updated.verifiedAt,
        confirmedAt: updated.confirmedAt,
      },
    });

    return { invoice: updated, auditLog: audit };
  });

  if (outcome.auditLog || outcome.invoice.status !== invoice.status) {
    broadcastInvoiceUpdate(outcome.invoice, outcome.auditLog);
  }
  syncBlockchainSubscriptions();

  return { invoice: outcome.invoice, duplicateRejected: outcome.duplicateRejected };
}

export async function createInvoiceForOrder(input: {
  orderNumber: string;
  userId: string;
  customerEmail: string;
  amountUsd: number;
  method: PaymentMethodKey;
  description: string;
}): Promise<{ ok: true; invoice: PaymentInvoiceRecord } | { ok: false; code: string; error: string }> {
  const cfg = getPaymentSystemStatus();
  if (cfg.mode === "awaiting_configuration") {
    return {
      ok: false,
      code: "AWAITING_PRODUCTION_CONFIG",
      error:
        "Cryptocurrency checkout is awaiting production configuration by the authorized account holder.",
    };
  }

  const provider = getPaymentProvider();
  const created = await provider.createInvoice({
    orderNumber: input.orderNumber,
    amountUsd: input.amountUsd,
    method: input.method,
    description: input.description,
  });

  const nowIso = new Date().toISOString();
  const invoice: PaymentInvoiceRecord = {
    invoiceId: makeInvoiceId(),
    orderId: null,
    orderNumber: input.orderNumber,
    userId: input.userId,
    customerEmail: input.customerEmail,
    provider: created.provider,
    providerPaymentId: created.providerPaymentId,
    currency: created.currency,
    network: created.network,
    expectedUsd: created.expectedUsd,
    expectedAmount: created.expectedAmount,
    receivedAmount: null,
    payAddress: created.payAddress,
    payUri: created.payUri,
    txId: null,
    status: "pending",
    createdAt: created.createdAt,
    expiresAt: created.expiresAt,
    transactionTimestamp: null,
    firstSeenAt: null,
    verifiedAt: null,
    confirmedAt: null,
    verificationReason:
      created.provider === "sandbox_test"
        ? "Admin Test Sandbox invoice created. Click Simulate Test Payment to test confirmation."
        : "Invoice created. WebSocket monitor listening for deposit.",
    reviewRequired: false,
    blockchainConfirmations: null,
    blockchainSource: null,
    reviewedBy: null,
    reviewedAt: null,
    reviewNote: null,
    isTest: created.provider === "sandbox_test",
    updatedAt: nowIso,
  };

  const audit = await withLedgerLock((ledger, helpers) => {
    ledger.invoices[invoice.invoiceId] = invoice;
    helpers.markDirty();
    return helpers.appendAudit({
      invoiceId: invoice.invoiceId,
      orderNumber: invoice.orderNumber,
      action: "invoice_created",
      actor: input.userId,
      statusAfter: "pending",
      txId: null,
      note: `Created ${invoice.currency} (${invoice.network}) invoice via ${provider.displayName}.`,
      details: {
        providerPaymentId: invoice.providerPaymentId,
        expectedAmount: invoice.expectedAmount,
        expiresAt: invoice.expiresAt,
      },
    });
  });

  broadcastInvoiceUpdate(invoice, audit);
  syncBlockchainSubscriptions();

  return { ok: true, invoice };
}

export async function linkOrderIdToInvoice(invoiceId: string, userId: string, orderId: string): Promise<PaymentInvoiceRecord | null> {
  return await withLedgerLock((ledger, helpers) => {
    const inv = ledger.invoices[invoiceId];
    if (!inv || inv.userId !== userId) return null;
    if (inv.orderId && inv.orderId !== orderId) return null;
    inv.orderId = orderId;
    inv.updatedAt = new Date().toISOString();
    helpers.markDirty();
    return inv;
  });
}

export async function submitTxIdAndVerify(params: {
  invoiceId: string;
  actorUid: string;
  isAdmin: boolean;
  rawTxId: string;
}): Promise<{ ok: true; invoice: PaymentInvoiceRecord } | { ok: false; statusCode: number; error: string }> {
  const existing = await withLedgerLock((ledger) => ledger.invoices[params.invoiceId] ?? null);
  if (!existing) {
    return { ok: false, statusCode: 404, error: "Invoice not found." };
  }
  if (existing.userId !== params.actorUid && !params.isAdmin) {
    return { ok: false, statusCode: 403, error: "You do not have permission to update this invoice." };
  }
  if (existing.status === "confirmed") {
    return { ok: false, statusCode: 409, error: "This invoice is already confirmed." };
  }

  const normalized = normalizeAndValidateTxId(existing.currency, params.rawTxId);
  if (!normalized.ok) {
    return { ok: false, statusCode: 400, error: normalized.error };
  }

  const dupCheck = await withLedgerLock((ledger, helpers) => {
    const owner = helpers.lookupTxOwner(normalized.txId);
    if (owner && owner !== existing.invoiceId) {
      helpers.appendAudit({
        invoiceId: existing.invoiceId,
        orderNumber: existing.orderNumber,
        action: "duplicate_tx_rejected",
        actor: params.actorUid,
        statusAfter: existing.status,
        txId: normalized.txId,
        note: `Rejected duplicate TxID submission (already bound to ${owner}).`,
        details: { conflictingInvoiceId: owner },
      });
      return owner;
    }
    const nowIso = new Date().toISOString();
    helpers.bindTxId(existing.invoiceId, normalized.txId);
    const inv = ledger.invoices[existing.invoiceId]!;
    inv.txId = normalized.txId;
    if (!inv.firstSeenAt) inv.firstSeenAt = nowIso;
    inv.updatedAt = nowIso;
    helpers.markDirty();
    helpers.appendAudit({
      invoiceId: inv.invoiceId,
      orderNumber: inv.orderNumber,
      action: "tx_submitted",
      actor: params.actorUid,
      statusAfter: inv.status,
      txId: normalized.txId,
      note: "Customer submitted transaction ID; starting independent verification.",
    });
    return null;
  });

  if (dupCheck) {
    return {
      ok: false,
      statusCode: 409,
      error: `This transaction ID has already been used on invoice ${dupCheck} and cannot be reused.`,
    };
  }

  const latest = await withLedgerLock((ledger) => ledger.invoices[params.invoiceId]!);
  const result = await runVerificationPass({
    invoice: latest,
    actor: params.actorUid,
    candidateTxId: normalized.txId,
  });

  if (result.duplicateRejected) {
    return { ok: false, statusCode: 409, error: result.duplicateRejected };
  }
  return { ok: true, invoice: result.invoice };
}

export async function verifyInvoiceNow(params: {
  invoiceId: string;
  actorUid: string;
  isAdmin: boolean;
}): Promise<{ ok: true; invoice: PaymentInvoiceRecord } | { ok: false; statusCode: number; error: string }> {
  const existing = await withLedgerLock((ledger) => ledger.invoices[params.invoiceId] ?? null);
  if (!existing) {
    return { ok: false, statusCode: 404, error: "Invoice not found." };
  }
  if (existing.userId !== params.actorUid && !params.isAdmin) {
    return { ok: false, statusCode: 403, error: "Access denied." };
  }
  const res = await runVerificationPass({
    invoice: existing,
    actor: params.actorUid,
  });
  return { ok: true, invoice: res.invoice };
}

export async function handleProviderWebhook(params: {
  body: unknown;
  headers: Record<string, string | string[] | undefined>;
}): Promise<{ ok: true; invoice: PaymentInvoiceRecord | null } | { ok: false; statusCode: number; error: string }> {
  const provider = getPaymentProvider();
  const verification = provider.verifyWebhook(params.body, params.headers);

  if (!verification.valid || !verification.providerPaymentId || !verification.signal) {
    await withLedgerLock((_ledger, helpers) => {
      helpers.appendAudit({
        invoiceId: "webhook",
        orderNumber: typeof (params.body as Record<string, unknown>)?.["order_id"] === "string"
          ? String((params.body as Record<string, unknown>)["order_id"])
          : "unknown",
        action: "webhook_signature_rejected",
        actor: `webhook:${provider.id}`,
        statusAfter: null,
        txId: null,
        note: verification.reason || "Webhook signature verification failed.",
      });
    });
    return {
      ok: false,
      statusCode: getPaymentSystemStatus().mode === "awaiting_configuration" ? 503 : 401,
      error: verification.reason || "Invalid webhook signature.",
    };
  }

  const invoice = await withLedgerLock((ledger, helpers) => {
    const found =
      Object.values(ledger.invoices).find(
        (i) =>
          i.providerPaymentId === verification.providerPaymentId ||
          (verification.orderNumber && i.orderNumber === verification.orderNumber),
      ) ?? null;

    if (!found) {
      helpers.appendAudit({
        invoiceId: "unmatched",
        orderNumber: verification.orderNumber || "unknown",
        action: "webhook_received",
        actor: `webhook:${provider.id}`,
        statusAfter: null,
        txId: verification.signal?.txId ?? null,
        note: `Verified IPN received for unknown provider payment ${verification.providerPaymentId}.`,
      });
      return null;
    }

    helpers.appendAudit({
      invoiceId: found.invoiceId,
      orderNumber: found.orderNumber,
      action: "webhook_received",
      actor: `webhook:${provider.id}`,
      statusAfter: found.status,
      txId: verification.signal?.txId ?? found.txId,
      note: `Verified IPN webhook (${verification.signal?.providerStatus}).`,
    });
    return found;
  });

  if (!invoice) {
    return { ok: true, invoice: null };
  }

  const numericExpected = Number(invoice.expectedAmount.split(" ")[0] ?? 0);
  const ticker =
    getPaymentSystemStatus().supportedMethods.find((m) => m.key === invoice.currency)?.providerTicker ??
    invoice.currency.toLowerCase();

  const updated = await runVerificationPass({
    invoice,
    actor: `webhook:${provider.id}`,
    overrideSignal: {
      ...verification.signal,
      expectedTicker: ticker,
      expectedAmount: numericExpected,
    },
    candidateTxId: verification.signal.txId ?? invoice.txId,
  });

  return { ok: true, invoice: updated.invoice };
}

export async function adminReviewInvoice(params: {
  invoiceId: string;
  adminUid: string;
  decision: "approve" | "reject";
  note: string;
}): Promise<{ ok: true; invoice: PaymentInvoiceRecord } | { ok: false; statusCode: number; error: string }> {
  const outcome = await withLedgerLock((ledger, helpers) => {
    const inv = ledger.invoices[params.invoiceId];
    if (!inv) return { ok: false as const, statusCode: 404, error: "Invoice not found." };

    const nowIso = new Date().toISOString();
    const cleanNote =
      params.note.trim().slice(0, 500) ||
      (params.decision === "approve" ? "Approved by administrator." : "Rejected by administrator.");

    let audit: PaymentAuditLogRecord;
    if (params.decision === "approve") {
      inv.status = "confirmed";
      inv.confirmedAt = inv.confirmedAt ?? nowIso;
      inv.verifiedAt = nowIso;
      inv.reviewRequired = false;
      inv.reviewedBy = params.adminUid;
      inv.reviewedAt = nowIso;
      inv.reviewNote = cleanNote;
      inv.verificationReason = `Manually approved by admin: ${cleanNote}`;
      inv.updatedAt = nowIso;
      helpers.markDirty();
      audit = helpers.appendAudit({
        invoiceId: inv.invoiceId,
        orderNumber: inv.orderNumber,
        action: "admin_review_approved",
        actor: params.adminUid,
        statusAfter: "confirmed",
        txId: inv.txId,
        note: cleanNote,
      });
    } else {
      inv.status = "rejected";
      inv.verifiedAt = nowIso;
      inv.reviewRequired = false;
      inv.reviewedBy = params.adminUid;
      inv.reviewedAt = nowIso;
      inv.reviewNote = cleanNote;
      inv.verificationReason = `Manually rejected by admin: ${cleanNote}`;
      inv.updatedAt = nowIso;
      helpers.markDirty();
      audit = helpers.appendAudit({
        invoiceId: inv.invoiceId,
        orderNumber: inv.orderNumber,
        action: "admin_review_rejected",
        actor: params.adminUid,
        statusAfter: "rejected",
        txId: inv.txId,
        note: cleanNote,
      });
    }
    return { ok: true as const, invoice: inv, audit };
  });

  if (outcome.ok) {
    broadcastInvoiceUpdate(outcome.invoice, outcome.audit);
    syncBlockchainSubscriptions();
    return { ok: true, invoice: outcome.invoice };
  }
  return outcome;
}

export async function simulateTestConfirmation(params: {
  invoiceId: string;
  actorUid: string;
  isAdmin: boolean;
}): Promise<{ ok: true; invoice: PaymentInvoiceRecord } | { ok: false; statusCode: number; error: string }> {
  const sysCfg = getPaymentSystemStatus();
  if (sysCfg.mode !== "sandbox_test") {
    return {
      ok: false,
      statusCode: 403,
      error: "Test payment simulation is only available while Checkout Mode is set to Test Sandbox.",
    };
  }

  const outcome = await withLedgerLock((ledger, helpers) => {
    const inv = ledger.invoices[params.invoiceId];
    if (!inv) {
      return { ok: false as const, statusCode: 404, error: "Invoice not found." };
    }
    if (inv.userId !== params.actorUid && !params.isAdmin) {
      return { ok: false as const, statusCode: 403, error: "Access denied for this invoice." };
    }
    if (!inv.isTest || inv.provider !== "sandbox_test") {
      return {
        ok: false as const,
        statusCode: 403,
        error: "Simulated confirmation is restricted to Test Sandbox invoices.",
      };
    }
    if (inv.status === "confirmed") {
      return { ok: false as const, statusCode: 409, error: "This test invoice is already confirmed." };
    }

    const nowIso = new Date().toISOString();
    const simulatedTxId = `TEST-TX-${crypto.randomBytes(12).toString("hex").toUpperCase()}`;
    helpers.bindTxId(inv.invoiceId, simulatedTxId);

    inv.txId = simulatedTxId;
    inv.status = "confirmed";
    inv.isTest = true;
    inv.receivedAmount = inv.expectedAmount;
    inv.transactionTimestamp = nowIso;
    inv.firstSeenAt = inv.firstSeenAt ?? nowIso;
    inv.verifiedAt = nowIso;
    inv.confirmedAt = nowIso;
    inv.blockchainConfirmations = 1;
    inv.blockchainSource = "sandbox-test";
    inv.verificationReason = "Simulated test confirmation (no real crypto transferred).";
    inv.reviewRequired = false;
    inv.updatedAt = nowIso;

    helpers.markDirty();
    const audit = helpers.appendAudit({
      invoiceId: inv.invoiceId,
      orderNumber: inv.orderNumber,
      action: "test_payment_simulated",
      actor: params.actorUid,
      statusAfter: "confirmed",
      txId: simulatedTxId,
      note: "Simulated test payment confirmation (no real funds).",
      details: {
        expectedAmount: inv.expectedAmount,
        confirmedAt: nowIso,
      },
    });

    return { ok: true as const, invoice: inv, audit };
  });

  if (outcome.ok) {
    broadcastInvoiceUpdate(outcome.invoice, outcome.audit);
    return { ok: true, invoice: outcome.invoice };
  }
  return outcome;
}

function round8(val: number): number {
  return Math.max(0, Math.round(val * 1e8) / 1e8);
}

function parseCryptoNumeric(amountStr: string | null | undefined): number {
  if (!amountStr) return 0;
  const num = Number.parseFloat(String(amountStr).trim().split(/\s+/)[0] ?? "0");
  return Number.isFinite(num) && num > 0 ? num : 0;
}

function computeBalancesFromData(
  invoices: PaymentInvoiceRecord[],
  withdrawals: WithdrawalRecord[],
  scope: "live" | "test",
): CurrencyBalanceSummary[] {
  const rates = getLiveRatesSnapshot();
  const wantTest = scope === "test";

  return PAYMENT_METHODS.map((pm) => {
    let confirmedTotal = 0;
    for (const inv of invoices) {
      const invIsTest = Boolean(inv.isTest || inv.provider === "sandbox_test");
      if (invIsTest !== wantTest) continue;
      if (inv.currency !== pm.key || inv.status !== "confirmed") continue;
      confirmedTotal += parseCryptoNumeric(inv.receivedAmount ?? inv.expectedAmount);
    }

    let withdrawnTotal = 0;
    let pendingWithdrawal = 0;
    for (const w of withdrawals) {
      if (Boolean(w.isTest) !== wantTest) continue;
      if (w.currency !== pm.key || w.status === "failed") continue;
      if (w.status === "completed") {
        withdrawnTotal += w.amountCrypto;
      } else {
        pendingWithdrawal += w.amountCrypto;
      }
    }

    const availableBalance = round8(confirmedTotal - withdrawnTotal - pendingWithdrawal);
    const usdRate = rates[pm.key]?.usdPrice ?? 0;
    const availableUsd = Math.round(availableBalance * usdRate * 100) / 100;

    return {
      currency: pm.key,
      label: pm.label,
      network: pm.network,
      confirmedTotal: round8(confirmedTotal),
      withdrawnTotal: round8(withdrawnTotal),
      pendingWithdrawal: round8(pendingWithdrawal),
      availableBalance,
      availableUsd,
    };
  });
}

export async function computeOwnerBalances(scope: "live" | "test"): Promise<{
  balances: CurrencyBalanceSummary[];
  withdrawals: WithdrawalRecord[];
}> {
  return await withLedgerLock((ledger) => {
    const invoices = Object.values(ledger.invoices);
    const withdrawals = Object.values(ledger.withdrawals)
      .filter((w) => Boolean(w.isTest) === (scope === "test"))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return {
      balances: computeBalancesFromData(invoices, Object.values(ledger.withdrawals), scope),
      withdrawals,
    };
  });
}

export async function requestOwnerWithdrawal(params: {
  adminUid: string;
  currency: PaymentMethodKey;
  amountCrypto: number;
  destinationAddress: string;
  scope: "live" | "test";
}): Promise<
  | { ok: true; withdrawal: WithdrawalRecord; balances: CurrencyBalanceSummary[] }
  | { ok: false; statusCode: number; error: string }
> {
  const cleanAddress = params.destinationAddress.trim();
  if (!cleanAddress) {
    return { ok: false, statusCode: 400, error: `Enter a valid ${params.currency} destination address.` };
  }
  const addrCheck = validatePublicReceiveAddress(params.currency, cleanAddress);
  if (!addrCheck.ok) {
    return { ok: false, statusCode: 400, error: addrCheck.error };
  }

  const cleanAmount = Math.round(params.amountCrypto * 1e8) / 1e8;
  if (!Number.isFinite(cleanAmount) || cleanAmount <= 0) {
    return { ok: false, statusCode: 400, error: "Withdrawal amount must be greater than zero." };
  }

  const sysCfg = getPaymentSystemStatus();
  const isTestScope = params.scope === "test";
  if (isTestScope && sysCfg.mode !== "sandbox_test") {
    return {
      ok: false,
      statusCode: 400,
      error: "Enable Admin Test Sandbox mode in Admin → Payments before processing sandbox withdrawals.",
    };
  }
  if (!isTestScope && sysCfg.mode === "awaiting_configuration") {
    return {
      ok: false,
      statusCode: 503,
      error: "Live payment gateway is awaiting production configuration.",
    };
  }

  const pmMeta = PAYMENT_METHODS.find((m) => m.key === params.currency)!;
  const rates = getLiveRatesSnapshot();
  const usdRate = rates[params.currency]?.usdPrice ?? 0;
  const amountUsdAtRequest = Math.round(cleanAmount * usdRate * 100) / 100;
  const providerName = isTestScope ? "sandbox_test" : sysCfg.provider;

  // Step 1: Atomically validate available balance and reserve the withdrawal record
  const reserve = await withLedgerLock((ledger, helpers) => {
    const balances = computeBalancesFromData(
      Object.values(ledger.invoices),
      Object.values(ledger.withdrawals),
      params.scope,
    );
    const coinBal = balances.find((b) => b.currency === params.currency)!;
    if (cleanAmount > coinBal.availableBalance + 1e-8) {
      return {
        ok: false as const,
        statusCode: 400,
        error: `Insufficient ${params.currency} balance. Available: ${coinBal.availableBalance} ${params.currency}.`,
      };
    }

    const effectiveAmount = Math.min(cleanAmount, coinBal.availableBalance);
    const nowIso = new Date().toISOString();
    const withdrawalId = makeWithdrawalId();
    const isNowPaymentsLive = !isTestScope && providerName === "nowpayments";

    const record: WithdrawalRecord = {
      withdrawalId,
      currency: params.currency,
      network: pmMeta.network,
      amountCrypto: effectiveAmount,
      amountUsdAtRequest,
      destinationAddress: addrCheck.address,
      status: isNowPaymentsLive ? "processing" : "completed",
      provider: providerName,
      providerPayoutId: null,
      txId: isTestScope
        ? `TEST-PAYOUT-${crypto.randomBytes(10).toString("hex").toUpperCase()}`
        : null,
      isTest: isTestScope,
      requestedBy: params.adminUid,
      note: isTestScope
        ? "Simulated sandbox test withdrawal (no real crypto sent)."
        : isNowPaymentsLive
          ? "Submitting custodial payout via NOWPayments..."
          : "Recorded direct-wallet treasury withdrawal settlement.",
      createdAt: nowIso,
      completedAt: isNowPaymentsLive ? null : nowIso,
    };

    ledger.withdrawals[withdrawalId] = record;
    helpers.markDirty();
    helpers.appendAudit({
      invoiceId: withdrawalId,
      orderNumber: "WALLET",
      action: isNowPaymentsLive ? "withdrawal_requested" : "withdrawal_completed",
      actor: params.adminUid,
      statusAfter: null,
      txId: record.txId,
      note: `${isTestScope ? "[TEST] " : ""}Withdrew ${effectiveAmount} ${params.currency} to ${addrCheck.address}.`,
      details: {
        currency: params.currency,
        amountCrypto: effectiveAmount,
        isTest: isTestScope,
        provider: providerName,
      },
    });

    return {
      ok: true as const,
      record,
      isNowPaymentsLive,
      balances: computeBalancesFromData(
        Object.values(ledger.invoices),
        Object.values(ledger.withdrawals),
        params.scope,
      ),
    };
  });

  if (!reserve.ok) {
    return reserve;
  }

  // Step 2: If NOWPayments custody is active for live funds, execute real API payout outside lock
  if (reserve.isNowPaymentsLive) {
    try {
      const payout = await executeNowPaymentsPayout({
        address: reserve.record.destinationAddress,
        currency: params.currency,
        amount: reserve.record.amountCrypto,
        uniqueExternalId: reserve.record.withdrawalId,
      });

      const updated = await withLedgerLock((ledger, helpers) => {
        const rec = ledger.withdrawals[reserve.record.withdrawalId]!;
        rec.providerPayoutId = payout.payoutId;
        rec.status = payout.status.toUpperCase() === "FINISHED" ? "completed" : "processing";
        if (rec.status === "completed") rec.completedAt = new Date().toISOString();
        rec.note = `NOWPayments payout #${payout.payoutId} (${payout.status}).`;
        helpers.markDirty();
        helpers.appendAudit({
          invoiceId: rec.withdrawalId,
          orderNumber: "WALLET",
          action: rec.status === "completed" ? "withdrawal_completed" : "withdrawal_requested",
          actor: params.adminUid,
          statusAfter: null,
          txId: null,
          note: rec.note,
        });
        return {
          record: rec,
          balances: computeBalancesFromData(
            Object.values(ledger.invoices),
            Object.values(ledger.withdrawals),
            params.scope,
          ),
        };
      });

      return { ok: true, withdrawal: updated.record, balances: updated.balances };
    } catch (err) {
      const msg = err instanceof Error ? err.message : "NOWPayments payout failed.";
      await withLedgerLock((ledger, helpers) => {
        const rec = ledger.withdrawals[reserve.record.withdrawalId]!;
        rec.status = "failed";
        rec.note = msg;
        helpers.markDirty();
        helpers.appendAudit({
          invoiceId: rec.withdrawalId,
          orderNumber: "WALLET",
          action: "withdrawal_failed",
          actor: params.adminUid,
          statusAfter: null,
          txId: null,
          note: `Withdrawal failed: ${msg}`,
        });
      });
      return { ok: false, statusCode: 502, error: msg };
    }
  }

  return { ok: true, withdrawal: reserve.record, balances: reserve.balances };
}

export function getAllWithdrawals(scope?: "live" | "test"): WithdrawalRecord[] {
  const all = listWithdrawalsSnapshot();
  if (!scope) return all;
  return all.filter((w) => Boolean(w.isTest) === (scope === "test"));
}
