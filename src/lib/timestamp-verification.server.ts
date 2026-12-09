import type { PaymentMethodKey } from "./catalog";
import type { BlockchainLookupResult } from "./blockchain.server";
import type { PaymentAuditAction, PaymentInvoiceRecord, PaymentInvoiceStatus } from "./payments.types";

export type ProviderVerificationSignal = {
  found: boolean;
  providerStatus: string; // e.g. waiting, confirming, confirmed, sending, partially_paid, finished, failed, expired
  payAddress: string | null;
  payCurrencyTicker: string | null;
  expectedTicker: string;
  expectedAmount: number;
  actuallyPaid: number | null;
  txId: string | null;
  providerCreatedAt: string | null;
  providerUpdatedAt: string | null;
};

export type VerificationEvaluation = {
  nextStatus: PaymentInvoiceStatus;
  transactionTimestamp: string | null;
  firstSeenAt: string | null;
  verifiedAt: string;
  confirmedAt: string | null;
  receivedAmount: string | null;
  blockchainConfirmations: number | null;
  blockchainSource: string | null;
  reviewRequired: boolean;
  reason: string;
  auditAction: PaymentAuditAction;
  shouldClearCartAndConfirmOrder: boolean;
};

const AMOUNT_TOLERANCE_RATIO = 0.995; // Allow up to 0.5% network precision rounding variance, never large underpayment

function parseUtcMs(iso: string | null | undefined): number | null {
  if (!iso || typeof iso !== "string") return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Pure strict timestamp & payment verification engine.
 * Never trusts client-side timestamps or client-claimed confirmations.
 */
export function evaluatePaymentVerification(params: {
  invoice: PaymentInvoiceRecord;
  nowUtcIso: string;
  duplicateInvoiceId: string | null;
  txId: string | null;
  providerSignal: ProviderVerificationSignal | null;
  blockchain: BlockchainLookupResult | null;
}): VerificationEvaluation {
  const { invoice, nowUtcIso, duplicateInvoiceId, txId, providerSignal, blockchain } = params;
  const nowMs = parseUtcMs(nowUtcIso) ?? Date.now();
  const createdMs = parseUtcMs(invoice.createdAt);
  const expiresMs = parseUtcMs(invoice.expiresAt);

  if (createdMs == null || expiresMs == null) {
    return {
      nextStatus: "manual_review",
      transactionTimestamp: invoice.transactionTimestamp,
      firstSeenAt: invoice.firstSeenAt,
      verifiedAt: nowUtcIso,
      confirmedAt: null,
      receivedAmount: invoice.receivedAmount,
      blockchainConfirmations: blockchain?.confirmations ?? invoice.blockchainConfirmations,
      blockchainSource: blockchain?.source ?? invoice.blockchainSource,
      reviewRequired: true,
      reason: "Invoice creation or expiration UTC timestamp is missing or malformed.",
      auditAction: "marked_manual_review",
      shouldClearCartAndConfirmOrder: false,
    };
  }

  // 1. Duplicate transaction prevention
  if (duplicateInvoiceId && duplicateInvoiceId !== invoice.invoiceId) {
    return {
      nextStatus: "rejected",
      transactionTimestamp: invoice.transactionTimestamp,
      firstSeenAt: invoice.firstSeenAt ?? nowUtcIso,
      verifiedAt: nowUtcIso,
      confirmedAt: null,
      receivedAmount: invoice.receivedAmount,
      blockchainConfirmations: blockchain?.confirmations ?? null,
      blockchainSource: blockchain?.source ?? null,
      reviewRequired: false,
      reason: `Duplicate transaction ID rejected (already bound to invoice ${duplicateInvoiceId}).`,
      auditAction: "duplicate_tx_rejected",
      shouldClearCartAndConfirmOrder: false,
    };
  }

  // 2. Provider currency / network / destination integrity check
  if (providerSignal?.found) {
    if (
      providerSignal.payCurrencyTicker &&
      providerSignal.payCurrencyTicker.toLowerCase() !== providerSignal.expectedTicker.toLowerCase()
    ) {
      return {
        nextStatus: "failed",
        transactionTimestamp: invoice.transactionTimestamp,
        firstSeenAt: invoice.firstSeenAt,
        verifiedAt: nowUtcIso,
        confirmedAt: null,
        receivedAmount: invoice.receivedAmount,
        blockchainConfirmations: null,
        blockchainSource: null,
        reviewRequired: false,
        reason: `Currency/network mismatch: expected ${providerSignal.expectedTicker}, received ${providerSignal.payCurrencyTicker}.`,
        auditAction: "payment_failed",
        shouldClearCartAndConfirmOrder: false,
      };
    }
    if (
      providerSignal.payAddress &&
      providerSignal.payAddress.toLowerCase() !== invoice.payAddress.toLowerCase()
    ) {
      return {
        nextStatus: "failed",
        transactionTimestamp: invoice.transactionTimestamp,
        firstSeenAt: invoice.firstSeenAt,
        verifiedAt: nowUtcIso,
        confirmedAt: null,
        receivedAmount: invoice.receivedAmount,
        blockchainConfirmations: null,
        blockchainSource: null,
        reviewRequired: false,
        reason: "Destination wallet address mismatch between provider and invoice.",
        auditAction: "payment_failed",
        shouldClearCartAndConfirmOrder: false,
      };
    }
  }

  if (blockchain?.foundOnChain && blockchain.destinationMatches === false) {
    return {
      nextStatus: "failed",
      transactionTimestamp: blockchain.transactionTimestamp ?? invoice.transactionTimestamp,
      firstSeenAt: invoice.firstSeenAt ?? nowUtcIso,
      verifiedAt: nowUtcIso,
      confirmedAt: null,
      receivedAmount:
        blockchain.amountReceived != null ? String(blockchain.amountReceived) : invoice.receivedAmount,
      blockchainConfirmations: blockchain.confirmations,
      blockchainSource: blockchain.source,
      reviewRequired: false,
      reason: `On-chain transaction did not transfer funds to invoice address ${invoice.payAddress}.`,
      auditAction: "payment_failed",
      shouldClearCartAndConfirmOrder: false,
    };
  }

  const providerStatus = providerSignal?.providerStatus?.toLowerCase() ?? "";
  const isProviderFailed = providerStatus === "failed" || providerStatus === "refunded";
  if (isProviderFailed) {
    return {
      nextStatus: "failed",
      transactionTimestamp: blockchain?.transactionTimestamp ?? invoice.transactionTimestamp,
      firstSeenAt: invoice.firstSeenAt,
      verifiedAt: nowUtcIso,
      confirmedAt: null,
      receivedAmount:
        providerSignal?.actuallyPaid != null ? String(providerSignal.actuallyPaid) : invoice.receivedAmount,
      blockchainConfirmations: blockchain?.confirmations ?? null,
      blockchainSource: blockchain?.source ?? null,
      reviewRequired: false,
      reason: `Payment processor reported terminal status: ${providerStatus}.`,
      auditAction: "payment_failed",
      shouldClearCartAndConfirmOrder: false,
    };
  }

  const observedOnProvider = Boolean(
    providerSignal?.found &&
      ["confirming", "confirmed", "sending", "partially_paid", "finished"].includes(providerStatus),
  );
  const observedOnChain = Boolean(blockchain?.foundOnChain);
  const hasObservedTx = Boolean(txId || observedOnProvider || observedOnChain);
  const firstSeenAt = hasObservedTx ? invoice.firstSeenAt ?? nowUtcIso : invoice.firstSeenAt;

  // Compute best available received amount
  const numericExpected = Number(invoice.expectedAmount.split(" ")[0] ?? 0);
  const effectivePaid =
    providerSignal?.actuallyPaid != null && providerSignal.actuallyPaid > 0
      ? providerSignal.actuallyPaid
      : blockchain?.amountReceived != null && blockchain.amountReceived > 0
        ? blockchain.amountReceived
        : invoice.receivedAmount != null
          ? Number(invoice.receivedAmount.split(" ")[0] ?? 0)
          : null;
  const formattedPaid = effectivePaid != null ? `${effectivePaid} ${invoice.currency}` : invoice.receivedAmount;

  // 3. No transaction observed yet anywhere
  if (!hasObservedTx) {
    if (nowMs > expiresMs || providerStatus === "expired") {
      return {
        nextStatus: "expired",
        transactionTimestamp: null,
        firstSeenAt: null,
        verifiedAt: nowUtcIso,
        confirmedAt: null,
        receivedAmount: null,
        blockchainConfirmations: null,
        blockchainSource: null,
        reviewRequired: false,
        reason: "Invoice expired before any blockchain transaction was observed.",
        auditAction: "payment_expired",
        shouldClearCartAndConfirmOrder: false,
      };
    }
    return {
      nextStatus: "pending",
      transactionTimestamp: null,
      firstSeenAt: null,
      verifiedAt: nowUtcIso,
      confirmedAt: null,
      receivedAmount: null,
      blockchainConfirmations: null,
      blockchainSource: null,
      reviewRequired: false,
      reason: "Waiting for deposit transaction within invoice window.",
      auditAction: "verification_checked",
      shouldClearCartAndConfirmOrder: false,
    };
  }

  // 4. Authoritative blockchain timestamp extraction (never client clock!)
  const trustworthyChainTs =
    blockchain?.foundOnChain && blockchain.timestampReliable && blockchain.transactionTimestamp
      ? blockchain.transactionTimestamp
      : null;

  const txTsMs = parseUtcMs(trustworthyChainTs ?? invoice.transactionTimestamp);

  // If chain says tx exists & is confirmed OR provider claims finalized/finished/confirmed, timestamp MUST be trustworthy
  const providerClaimsFinal = providerStatus === "finished" || providerStatus === "confirmed";
  const chainConfirmed = Boolean(blockchain?.foundOnChain && blockchain.confirmed);

  if (chainConfirmed && txTsMs == null) {
    return {
      nextStatus: "manual_review",
      transactionTimestamp: null,
      firstSeenAt,
      verifiedAt: nowUtcIso,
      confirmedAt: null,
      receivedAmount: formattedPaid,
      blockchainConfirmations: blockchain?.confirmations ?? null,
      blockchainSource: blockchain?.source ?? null,
      reviewRequired: true,
      reason: "Confirmed on chain, but trustworthy blockchain block timestamp could not be determined.",
      auditAction: "marked_manual_review",
      shouldClearCartAndConfirmOrder: false,
    };
  }

  if (providerClaimsFinal && txTsMs == null) {
    return {
      nextStatus: "manual_review",
      transactionTimestamp: null,
      firstSeenAt,
      verifiedAt: nowUtcIso,
      confirmedAt: null,
      receivedAmount: formattedPaid,
      blockchainConfirmations: blockchain?.confirmations ?? null,
      blockchainSource: blockchain?.source ?? "provider",
      reviewRequired: true,
      reason: "Provider reported completion, but trustworthy blockchain inclusion timestamp is missing or unverified.",
      auditAction: "marked_manual_review",
      shouldClearCartAndConfirmOrder: false,
    };
  }

  // 5. Enforce strict timestamp bounds once we have a trustworthy blockchain timestamp
  const resolvedTxTsIso =
    txTsMs != null ? new Date(txTsMs).toISOString() : invoice.transactionTimestamp;

  if (txTsMs != null) {
    if (txTsMs < createdMs) {
      return {
        nextStatus: "rejected",
        transactionTimestamp: resolvedTxTsIso,
        firstSeenAt,
        verifiedAt: nowUtcIso,
        confirmedAt: null,
        receivedAmount: formattedPaid,
        blockchainConfirmations: blockchain?.confirmations ?? invoice.blockchainConfirmations,
        blockchainSource: blockchain?.source ?? invoice.blockchainSource,
        reviewRequired: false,
        reason: "Transaction blockchain timestamp is earlier than invoice creation time (tx reuse/replay rejected).",
        auditAction: "rejected_before_created",
        shouldClearCartAndConfirmOrder: false,
      };
    }

    if (txTsMs > expiresMs) {
      return {
        nextStatus: "late_payment",
        transactionTimestamp: resolvedTxTsIso,
        firstSeenAt,
        verifiedAt: nowUtcIso,
        confirmedAt: null,
        receivedAmount: formattedPaid,
        blockchainConfirmations: blockchain?.confirmations ?? invoice.blockchainConfirmations,
        blockchainSource: blockchain?.source ?? invoice.blockchainSource,
        reviewRequired: true,
        reason: "Transaction blockchain timestamp is after invoice expiration; flagged as late_payment for admin review.",
        auditAction: "marked_late_payment",
        shouldClearCartAndConfirmOrder: false,
      };
    }
  } else {
    // No reliable block timestamp yet (e.g. mempool/unconfirmed tx still propagating)
    if (nowMs > expiresMs && !observedOnChain && !observedOnProvider) {
      return {
        nextStatus: "expired",
        transactionTimestamp: null,
        firstSeenAt,
        verifiedAt: nowUtcIso,
        confirmedAt: null,
        receivedAmount: formattedPaid,
        blockchainConfirmations: null,
        blockchainSource: blockchain?.source ?? null,
        reviewRequired: false,
        reason: "Submitted transaction was not found on chain before invoice expiration.",
        auditAction: "payment_expired",
        shouldClearCartAndConfirmOrder: false,
      };
    }

    if (nowMs > expiresMs && (observedOnChain || observedOnProvider)) {
      return {
        nextStatus: "confirming",
        transactionTimestamp: null,
        firstSeenAt,
        verifiedAt: nowUtcIso,
        confirmedAt: null,
        receivedAmount: formattedPaid,
        blockchainConfirmations: blockchain?.confirmations ?? 0,
        blockchainSource: blockchain?.source ?? "provider",
        reviewRequired: false,
        reason: "Transaction detected while awaiting block inclusion/confirmation timestamp.",
        auditAction: "payment_confirming",
        shouldClearCartAndConfirmOrder: false,
      };
    }

    return {
      nextStatus: observedOnChain || observedOnProvider ? "confirming" : "pending",
      transactionTimestamp: null,
      firstSeenAt,
      verifiedAt: nowUtcIso,
      confirmedAt: null,
      receivedAmount: formattedPaid,
      blockchainConfirmations: blockchain?.confirmations ?? (observedOnChain ? 0 : null),
      blockchainSource: blockchain?.source ?? null,
      reviewRequired: false,
      reason: observedOnChain || observedOnProvider
        ? "Transaction detected; waiting for block inclusion timestamp & confirmations."
        : "Transaction reference recorded; awaiting detection on blockchain or gateway.",
      auditAction: observedOnChain || observedOnProvider ? "payment_confirming" : "verification_checked",
      shouldClearCartAndConfirmOrder: false,
    };
  }

  // At this point: createdMs <= txTsMs <= expiresMs (valid invoice window!)
  // Even if nowMs > expiresMs ("Payment included before expiration but confirmed afterward: continue confirmation checks"),
  // we NEVER mark expired or late_payment because txTsMs <= expiresMs.

  // 6. Check payment amount completeness
  if (effectivePaid != null && numericExpected > 0 && effectivePaid < numericExpected * AMOUNT_TOLERANCE_RATIO) {
    return {
      nextStatus: "manual_review",
      transactionTimestamp: resolvedTxTsIso,
      firstSeenAt,
      verifiedAt: nowUtcIso,
      confirmedAt: null,
      receivedAmount: formattedPaid,
      blockchainConfirmations: blockchain?.confirmations ?? invoice.blockchainConfirmations,
      blockchainSource: blockchain?.source ?? invoice.blockchainSource,
      reviewRequired: true,
      reason: `Underpayment detected (${effectivePaid} received vs ${numericExpected} ${invoice.currency} expected).`,
      auditAction: "marked_manual_review",
      shouldClearCartAndConfirmOrder: false,
    };
  }

  // 7. Confirmation gate: require both trustworthy blockchain confirmation and (if provider signal present) confirmed/finished provider state
  const awaitingProviderFinalization = Boolean(
    providerSignal?.found && !["confirmed", "finished"].includes(providerStatus),
  );
  if (!chainConfirmed || awaitingProviderFinalization) {
    return {
      nextStatus: "confirming",
      transactionTimestamp: resolvedTxTsIso,
      firstSeenAt,
      verifiedAt: nowUtcIso,
      confirmedAt: null,
      receivedAmount: formattedPaid,
      blockchainConfirmations: blockchain?.confirmations ?? invoice.blockchainConfirmations,
      blockchainSource: blockchain?.source ?? invoice.blockchainSource,
      reviewRequired: false,
      reason: "Transaction included within invoice window; continuing confirmation checks.",
      auditAction: "payment_confirming",
      shouldClearCartAndConfirmOrder: false,
    };
  }

  // 8. Fully verified & confirmed! Record confirmedAt separately from transactionTimestamp.
  return {
    nextStatus: "confirmed",
    transactionTimestamp: resolvedTxTsIso,
    firstSeenAt,
    verifiedAt: nowUtcIso,
    confirmedAt: invoice.confirmedAt ?? nowUtcIso,
    receivedAmount: formattedPaid,
    blockchainConfirmations: blockchain?.confirmations ?? 1,
    blockchainSource: blockchain?.source ?? invoice.blockchainSource,
    reviewRequired: false,
    reason: "Independently verified on blockchain and confirmed within invoice validity window.",
    auditAction: "payment_confirmed",
    shouldClearCartAndConfirmOrder: true,
  };
}

export function currencyLabelWithNetwork(currency: PaymentMethodKey): string {
  switch (currency) {
    case "USDT":
      return "USDT (TRC-20)";
    case "BTC":
      return "BTC (Bitcoin)";
    case "ETH":
      return "ETH (ERC-20)";
    case "LTC":
      return "LTC (Litecoin)";
    case "SOL":
      return "SOL (Solana)";
    case "USDC":
      return "USDC (ERC-20)";
  }
}
