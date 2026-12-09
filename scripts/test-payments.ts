import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { normalizeAndValidateTxId } from "../src/lib/blockchain.server";
import { priceOrder } from "../src/lib/orders.server";
import {
  computeOwnerBalances,
  createInvoiceForOrder,
  requestOwnerWithdrawal,
  simulateTestConfirmation,
} from "../src/lib/payment-service.server";
import { computeNowPaymentsHmac, getPaymentSystemStatus, verifyNowPaymentsSignature } from "../src/lib/payments.server";
import type { PaymentInvoiceRecord } from "../src/lib/payments.types";
import { evaluatePaymentVerification } from "../src/lib/timestamp-verification.server";
import { saveMerchantWalletConfig, validatePublicReceiveAddress } from "../src/lib/wallet-config.server";

function makeBaseInvoice(overrides?: Partial<PaymentInvoiceRecord>): PaymentInvoiceRecord {
  return {
    invoiceId: "INV-TEST-001",
    orderId: "ord_123",
    orderNumber: "DCR-1001",
    userId: "user_1",
    customerEmail: "buyer@example.com",
    provider: "nowpayments",
    providerPaymentId: "5077125051",
    currency: "USDT",
    network: "Tron (TRC-20)",
    expectedUsd: 9.99,
    expectedAmount: "9.99 USDT",
    receivedAmount: null,
    payAddress: "TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE",
    payUri: null,
    txId: null,
    status: "pending",
    createdAt: "2026-12-09T10:00:00.000Z",
    expiresAt: "2026-12-09T10:30:00.000Z",
    transactionTimestamp: null,
    firstSeenAt: null,
    verifiedAt: null,
    confirmedAt: null,
    verificationReason: null,
    reviewRequired: false,
    blockchainConfirmations: null,
    blockchainSource: null,
    reviewedBy: null,
    reviewedAt: null,
    reviewNote: null,
    updatedAt: "2026-12-09T10:00:00.000Z",
    ...overrides,
  };
}

test("1. Valid payment within invoice window confirms and records confirmedAt separately from transactionTimestamp", () => {
  const res = evaluatePaymentVerification({
    invoice: makeBaseInvoice(),
    nowUtcIso: "2026-12-09T10:15:00.000Z",
    duplicateInvoiceId: null,
    txId: "a".repeat(64),
    providerSignal: {
      found: true,
      providerStatus: "finished",
      payAddress: "TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE",
      payCurrencyTicker: "usdttrc20",
      expectedTicker: "usdttrc20",
      expectedAmount: 9.99,
      actuallyPaid: 9.99,
      txId: "a".repeat(64),
      providerCreatedAt: "2026-12-09T10:00:00.000Z",
      providerUpdatedAt: "2026-12-09T10:14:00.000Z",
    },
    blockchain: {
      foundOnChain: true,
      confirmed: true,
      confirmations: 12,
      transactionTimestamp: "2026-12-09T10:10:00.000Z",
      timestampReliable: true,
      destinationMatches: true,
      amountReceived: 9.99,
      networkMatched: true,
      source: "trongrid.io",
    },
  });

  assert.equal(res.nextStatus, "confirmed");
  assert.equal(res.transactionTimestamp, "2026-12-09T10:10:00.000Z");
  assert.equal(res.confirmedAt, "2026-12-09T10:15:00.000Z");
  assert.notEqual(res.transactionTimestamp, res.confirmedAt);
  assert.equal(res.shouldClearCartAndConfirmOrder, true);
});

test("2. Payment earlier than invoice createdAt is rejected", () => {
  const res = evaluatePaymentVerification({
    invoice: makeBaseInvoice(),
    nowUtcIso: "2026-12-09T10:05:00.000Z",
    duplicateInvoiceId: null,
    txId: "b".repeat(64),
    providerSignal: null,
    blockchain: {
      foundOnChain: true,
      confirmed: true,
      confirmations: 50,
      transactionTimestamp: "2026-12-09T09:58:00.000Z",
      timestampReliable: true,
      destinationMatches: true,
      amountReceived: 9.99,
      networkMatched: true,
      source: "trongrid.io",
    },
  });

  assert.equal(res.nextStatus, "rejected");
  assert.equal(res.auditAction, "rejected_before_created");
  assert.equal(res.shouldClearCartAndConfirmOrder, false);
});

test("3. Payment included after invoice expiresAt is marked late_payment for review", () => {
  const res = evaluatePaymentVerification({
    invoice: makeBaseInvoice(),
    nowUtcIso: "2026-12-09T10:40:00.000Z",
    duplicateInvoiceId: null,
    txId: "c".repeat(64),
    providerSignal: null,
    blockchain: {
      foundOnChain: true,
      confirmed: true,
      confirmations: 4,
      transactionTimestamp: "2026-12-09T10:35:00.000Z",
      timestampReliable: true,
      destinationMatches: true,
      amountReceived: 9.99,
      networkMatched: true,
      source: "trongrid.io",
    },
  });

  assert.equal(res.nextStatus, "late_payment");
  assert.equal(res.reviewRequired, true);
  assert.equal(res.shouldClearCartAndConfirmOrder, false);
});

test("4. Payment included before expiration but confirming afterward continues confirmation checks without expiring", () => {
  const confirmingPass = evaluatePaymentVerification({
    invoice: makeBaseInvoice(),
    nowUtcIso: "2026-12-09T10:35:00.000Z", // After expiresAt!
    duplicateInvoiceId: null,
    txId: "d".repeat(64),
    providerSignal: {
      found: true,
      providerStatus: "confirming",
      payAddress: "TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE",
      payCurrencyTicker: "usdttrc20",
      expectedTicker: "usdttrc20",
      expectedAmount: 9.99,
      actuallyPaid: 9.99,
      txId: "d".repeat(64),
      providerCreatedAt: "2026-12-09T10:00:00.000Z",
      providerUpdatedAt: "2026-12-09T10:34:00.000Z",
    },
    blockchain: {
      foundOnChain: true,
      confirmed: false,
      confirmations: 0,
      transactionTimestamp: "2026-12-09T10:25:00.000Z", // Included before expiresAt!
      timestampReliable: true,
      destinationMatches: true,
      amountReceived: 9.99,
      networkMatched: true,
      source: "mempool.space",
    },
  });

  assert.equal(confirmingPass.nextStatus, "confirming");
  assert.equal(confirmingPass.shouldClearCartAndConfirmOrder, false);

  const finalizedPass = evaluatePaymentVerification({
    invoice: makeBaseInvoice({
      status: confirmingPass.nextStatus,
      transactionTimestamp: confirmingPass.transactionTimestamp,
      firstSeenAt: confirmingPass.firstSeenAt,
    }),
    nowUtcIso: "2026-12-09T10:42:00.000Z", // Still after expiresAt, now finalized
    duplicateInvoiceId: null,
    txId: "d".repeat(64),
    providerSignal: {
      found: true,
      providerStatus: "finished",
      payAddress: "TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE",
      payCurrencyTicker: "usdttrc20",
      expectedTicker: "usdttrc20",
      expectedAmount: 9.99,
      actuallyPaid: 9.99,
      txId: "d".repeat(64),
      providerCreatedAt: "2026-12-09T10:00:00.000Z",
      providerUpdatedAt: "2026-12-09T10:41:00.000Z",
    },
    blockchain: {
      foundOnChain: true,
      confirmed: true,
      confirmations: 2,
      transactionTimestamp: "2026-12-09T10:25:00.000Z",
      timestampReliable: true,
      destinationMatches: true,
      amountReceived: 9.99,
      networkMatched: true,
      source: "mempool.space",
    },
  });

  assert.equal(finalizedPass.nextStatus, "confirmed");
  assert.equal(finalizedPass.shouldClearCartAndConfirmOrder, true);
});

test("5. Missing or unreliable timestamp is flagged for manual_review", () => {
  const res = evaluatePaymentVerification({
    invoice: makeBaseInvoice(),
    nowUtcIso: "2026-12-09T10:20:00.000Z",
    duplicateInvoiceId: null,
    txId: "e".repeat(64),
    providerSignal: {
      found: true,
      providerStatus: "finished",
      payAddress: "TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE",
      payCurrencyTicker: "usdttrc20",
      expectedTicker: "usdttrc20",
      expectedAmount: 9.99,
      actuallyPaid: 9.99,
      txId: "e".repeat(64),
      providerCreatedAt: null,
      providerUpdatedAt: null,
    },
    blockchain: {
      foundOnChain: true,
      confirmed: true,
      confirmations: 3,
      transactionTimestamp: null,
      timestampReliable: false,
      destinationMatches: true,
      amountReceived: 9.99,
      networkMatched: true,
      source: "trongrid.io",
    },
  });

  assert.equal(res.nextStatus, "manual_review");
  assert.equal(res.reviewRequired, true);
  assert.equal(res.shouldClearCartAndConfirmOrder, false);
});

test("6. Duplicate transaction ID bound to another invoice is rejected", () => {
  const res = evaluatePaymentVerification({
    invoice: makeBaseInvoice(),
    nowUtcIso: "2026-12-09T10:15:00.000Z",
    duplicateInvoiceId: "INV-EARLIER-999",
    txId: "f".repeat(64),
    providerSignal: null,
    blockchain: null,
  });

  assert.equal(res.nextStatus, "rejected");
  assert.equal(res.auditAction, "duplicate_tx_rejected");
  assert.equal(res.shouldClearCartAndConfirmOrder, false);
});

test("7. Destination address mismatch and currency mismatch fail verification", () => {
  const badAddr = evaluatePaymentVerification({
    invoice: makeBaseInvoice(),
    nowUtcIso: "2026-12-09T10:12:00.000Z",
    duplicateInvoiceId: null,
    txId: "1".repeat(64),
    providerSignal: null,
    blockchain: {
      foundOnChain: true,
      confirmed: true,
      confirmations: 1,
      transactionTimestamp: "2026-12-09T10:10:00.000Z",
      timestampReliable: true,
      destinationMatches: false,
      amountReceived: 9.99,
      networkMatched: true,
      source: "trongrid.io",
    },
  });
  assert.equal(badAddr.nextStatus, "failed");

  const badTicker = evaluatePaymentVerification({
    invoice: makeBaseInvoice(),
    nowUtcIso: "2026-12-09T10:12:00.000Z",
    duplicateInvoiceId: null,
    txId: "1".repeat(64),
    providerSignal: {
      found: true,
      providerStatus: "finished",
      payAddress: "TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE",
      payCurrencyTicker: "btc",
      expectedTicker: "usdttrc20",
      expectedAmount: 9.99,
      actuallyPaid: 9.99,
      txId: "1".repeat(64),
      providerCreatedAt: null,
      providerUpdatedAt: null,
    },
    blockchain: null,
  });
  assert.equal(badTicker.nextStatus, "failed");
});

test("8. NOWPayments HMAC-SHA512 webhook signature verifies sorted payloads and rejects tampering", () => {
  const secret = "test_ipn_secret_12345";
  const payload = {
    payment_id: "5077125051",
    payment_status: "finished",
    actually_paid: 9.99,
    nested: { b: 2, a: 1 },
  };
  const sig = computeNowPaymentsHmac(payload, secret);

  assert.equal(verifyNowPaymentsSignature(payload, sig, secret), true);
  assert.equal(verifyNowPaymentsSignature({ ...payload, actually_paid: 0.01 }, sig, secret), false);
  assert.equal(verifyNowPaymentsSignature(payload, "deadbeef".repeat(16), secret), false);
});

test("9. TxID validation handles all 6 supported currencies and rejects malformed strings", () => {
  assert.equal(normalizeAndValidateTxId("USDT", "A".repeat(64)).ok, true);
  assert.equal(normalizeAndValidateTxId("BTC", "b".repeat(64)).ok, true);
  assert.equal(normalizeAndValidateTxId("LTC", "c".repeat(64)).ok, true);
  assert.equal(normalizeAndValidateTxId("ETH", `0x${"d".repeat(64)}`).ok, true);
  assert.equal(normalizeAndValidateTxId("USDC", "e".repeat(64)).ok, true);
  assert.equal(
    normalizeAndValidateTxId("SOL", "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d111111111111111111111111").ok,
    true,
  );
  assert.equal(normalizeAndValidateTxId("ETH", "not-a-hash").ok, false);
  assert.equal(normalizeAndValidateTxId("SOL", "0x123").ok, false);
});

test("10. Unconfigured state defaults to non-live sandbox_test while Production Mode stays awaiting_configuration before wallets/approval", () => {
  const prevWalletPath = process.env["WALLET_CONFIG_PATH"];
  const tmpFile = path.join(os.tmpdir(), `decors-wallet-empty-${Date.now()}.json`);
  process.env["WALLET_CONFIG_PATH"] = tmpFile;
  delete process.env["PAYMENT_PROVIDER"];
  delete process.env["PAYMENT_LIVE_APPROVED"];

  try {
    const initialCfg = getPaymentSystemStatus();
    assert.equal(initialCfg.provider, "sandbox_test");
    assert.equal(initialCfg.mode, "sandbox_test");
    assert.equal(initialCfg.liveApproved, false);

    saveMerchantWalletConfig({
      addresses: {},
      liveApproved: false,
      checkoutMode: "auto",
      adminUid: "admin_1",
    });

    const prodCfg = getPaymentSystemStatus();
    assert.equal(prodCfg.provider, "direct_ws");
    assert.equal(prodCfg.mode, "awaiting_configuration");
    assert.equal(prodCfg.configured, false);
    assert.equal(prodCfg.liveApproved, false);
  } finally {
    if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    if (prevWalletPath === undefined) delete process.env["WALLET_CONFIG_PATH"];
    else process.env["WALLET_CONFIG_PATH"] = prevWalletPath;
  }
});

test("11. Public receive address validation accepts all 6 networks and rejects private keys or seed phrases", () => {
  assert.equal(validatePublicReceiveAddress("USDT", "TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE").ok, true);
  assert.equal(validatePublicReceiveAddress("BTC", "bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh").ok, true);
  assert.equal(validatePublicReceiveAddress("ETH", "0x742d35Cc6634C0532925a3b844Bc454e4438f44e").ok, true);
  assert.equal(validatePublicReceiveAddress("LTC", "ltc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjh000000").ok, true);
  assert.equal(validatePublicReceiveAddress("SOL", "11111111111111111111111111111111").ok, true);
  assert.equal(validatePublicReceiveAddress("USDC", "0x742d35Cc6634C0532925a3b844Bc454e4438f44e").ok, true);

  // Reject 64-char hex private keys & seed phrases
  assert.equal(validatePublicReceiveAddress("ETH", `0x${"a".repeat(64)}`).ok, false);
  assert.equal(validatePublicReceiveAddress("BTC", "a".repeat(64)).ok, false);
  assert.equal(validatePublicReceiveAddress("SOL", "word1 word2 word3 word4 word5 word6 word7 word8 word9 word10 word11 word12").ok, false);
});

test("12. Saving valid public receive addresses + live approval activates only configured currencies", () => {
  const prevWalletPath = process.env["WALLET_CONFIG_PATH"];
  const tmpFile = path.join(os.tmpdir(), `decors-wallet-live-${Date.now()}.json`);
  process.env["WALLET_CONFIG_PATH"] = tmpFile;

  try {
    const saved = saveMerchantWalletConfig({
      addresses: {
        BTC: "bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh",
        USDT: "TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE",
      },
      liveApproved: true,
      adminUid: "admin_1",
    });
    assert.equal(saved.ok, true);
    const cfg = getPaymentSystemStatus();
    assert.equal(cfg.mode, "live");
    assert.deepEqual(cfg.activeCurrencies, ["USDT", "BTC"]);
  } finally {
    if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    if (prevWalletPath === undefined) delete process.env["WALLET_CONFIG_PATH"];
    else process.env["WALLET_CONFIG_PATH"] = prevWalletPath;
  }
});

test("13. Coupon DIDDY overrides every item to $0.10 only for verified admins", () => {
  const catalog = [
    {
      id: "deco_1",
      name: "Aurora Ring",
      type: "Avatar Decoration",
      image_card: null,
      image_render: null,
      usd_price: 9.99,
      sold_out: false,
      upcoming: false,
      in_current_shop: true,
      stock: null,
      source: "api",
      hidden: false,
    },
    {
      id: "deco_2",
      name: "Cosmic Effect",
      type: "Profile Effect",
      image_card: null,
      image_render: null,
      usd_price: 12.99,
      sold_out: false,
      upcoming: false,
      in_current_shop: true,
      stock: null,
      source: "api",
      hidden: false,
    },
  ];
  const cart = [
    { id: "deco_1", quantity: 2 },
    { id: "deco_2", quantity: 1 },
  ];

  const nonAdmin = priceOrder(cart, catalog, { couponCode: "diddy", isAdmin: false });
  assert.equal(nonAdmin.ok, false);
  if (!nonAdmin.ok) assert.equal(nonAdmin.statusCode, 403);

  const badCode = priceOrder(cart, catalog, { couponCode: "FREE100", isAdmin: true });
  assert.equal(badCode.ok, false);

  const adminPriced = priceOrder(cart, catalog, { couponCode: " diddy ", isAdmin: true });
  assert.equal(adminPriced.ok, true);
  if (adminPriced.ok) {
    assert.equal(adminPriced.appliedCoupon, "DIDDY");
    assert.equal(adminPriced.lines[0]?.unit_price_usd, 0.1);
    assert.equal(adminPriced.lines[1]?.unit_price_usd, 0.1);
    assert.equal(adminPriced.total, 0.3);
  }
});

test("14. Sandbox test mode credits Owner Wallet balance and processes valid withdrawals while blocking overdraws and invalid addresses", async () => {
  const prevWalletPath = process.env["WALLET_CONFIG_PATH"];
  const prevLedgerPath = process.env["PAYMENT_LEDGER_PATH"];
  const tmpWallet = path.join(os.tmpdir(), `decors-wallet-sbx-${Date.now()}.json`);
  const tmpLedger = path.join(os.tmpdir(), `decors-ledger-sbx-${Date.now()}.json`);
  process.env["WALLET_CONFIG_PATH"] = tmpWallet;
  process.env["PAYMENT_LEDGER_PATH"] = tmpLedger;
  delete process.env["PAYMENT_PROVIDER"];

  try {
    const saved = saveMerchantWalletConfig({
      addresses: {},
      liveApproved: false,
      checkoutMode: "sandbox_test",
      adminUid: "admin_1",
    });
    assert.equal(saved.ok, true);

    const cfg = getPaymentSystemStatus();
    assert.equal(cfg.mode, "sandbox_test");
    assert.equal(cfg.provider, "sandbox_test");

    const created = await createInvoiceForOrder({
      orderNumber: "DCR-SBX-1",
      userId: "admin_1",
      customerEmail: "rrxoaky@gmail.com",
      amountUsd: 10,
      method: "USDT",
      description: "Test Sandbox Order",
    });
    assert.equal(created.ok, true);
    if (!created.ok) return;
    assert.equal(created.invoice.payAddress, "SANDBOX-TEST-ONLY (No real crypto)");
    assert.equal(created.invoice.isTest, true);

    // Reject a different non-admin user trying to confirm someone else's test invoice
    const denied = await simulateTestConfirmation({
      invoiceId: created.invoice.invoiceId,
      actorUid: "other_user",
      isAdmin: false,
    });
    assert.equal(denied.ok, false);

    const confirmed = await simulateTestConfirmation({
      invoiceId: created.invoice.invoiceId,
      actorUid: "admin_1",
      isAdmin: true,
    });
    assert.equal(confirmed.ok, true);
    if (!confirmed.ok) return;
    assert.equal(confirmed.invoice.status, "confirmed");

    // Live balance pool stays 0 (strict isolation from test funds)
    const livePool = await computeOwnerBalances("live");
    assert.equal(livePool.balances.find((b) => b.currency === "USDT")?.availableBalance, 0);

    // Test balance pool accumulates confirmed test invoice
    const testPool = await computeOwnerBalances("test");
    const usdtTest = testPool.balances.find((b) => b.currency === "USDT")!;
    assert.ok(usdtTest.availableBalance > 0);

    // Reject invalid address or private key on withdraw
    const badWithdraw = await requestOwnerWithdrawal({
      adminUid: "admin_1",
      currency: "USDT",
      amountCrypto: 1,
      destinationAddress: "not-a-tron-address",
      scope: "test",
    });
    assert.equal(badWithdraw.ok, false);

    // Reject overdraw above availableBalance
    const overdraw = await requestOwnerWithdrawal({
      adminUid: "admin_1",
      currency: "USDT",
      amountCrypto: usdtTest.availableBalance + 50,
      destinationAddress: "TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE",
      scope: "test",
    });
    assert.equal(overdraw.ok, false);

    // Valid withdrawal deducts balance cleanly
    const partialAmount = Math.round((usdtTest.availableBalance / 2) * 10000) / 10000;
    const goodWithdraw = await requestOwnerWithdrawal({
      adminUid: "admin_1",
      currency: "USDT",
      amountCrypto: partialAmount,
      destinationAddress: "TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE",
      scope: "test",
    });
    assert.equal(goodWithdraw.ok, true);
    if (goodWithdraw.ok) {
      assert.equal(goodWithdraw.withdrawal.status, "completed");
      assert.equal(goodWithdraw.withdrawal.isTest, true);
      const afterUsdt = goodWithdraw.balances.find((b) => b.currency === "USDT")!;
      assert.ok(afterUsdt.availableBalance < usdtTest.availableBalance);
      assert.equal(afterUsdt.withdrawnTotal, partialAmount);
    }
  } finally {
    if (fs.existsSync(tmpWallet)) fs.unlinkSync(tmpWallet);
    if (fs.existsSync(tmpLedger)) fs.unlinkSync(tmpLedger);
    if (prevWalletPath === undefined) delete process.env["WALLET_CONFIG_PATH"];
    else process.env["WALLET_CONFIG_PATH"] = prevWalletPath;
    if (prevLedgerPath === undefined) delete process.env["PAYMENT_LEDGER_PATH"];
    else process.env["PAYMENT_LEDGER_PATH"] = prevLedgerPath;
  }
});
