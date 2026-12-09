import 'dotenv/config';
import http from 'node:http';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import { z } from 'zod';
import { createServer as createViteServer } from 'vite';
import { MAX_QUANTITY, PAYMENT_METHOD_KEYS } from './src/lib/catalog';
import { fetchHistoryDates, fetchHistoryDay, getLiveShopCatalogue } from './src/lib/itemshop.server';
import { makeReference, priceOrder } from './src/lib/orders.server';
import { findInvoiceByOrderNumber, listInvoicesSnapshot, withLedgerLock } from './src/lib/payment-ledger.server';
import {
  adminReviewInvoice,
  computeOwnerBalances,
  createInvoiceForOrder,
  handleProviderWebhook,
  linkOrderIdToInvoice,
  requestOwnerWithdrawal,
  simulateTestConfirmation,
  submitTxIdAndVerify,
  verifyInvoiceNow,
} from './src/lib/payment-service.server';
import { getPaymentSystemStatus } from './src/lib/payments.server';
import { INVOICE_STATUS_KEYS } from './src/lib/payments.types';
import { getLiveRatesSnapshot, startLivePriceFeed } from './src/lib/price-feed.server';
import { getMerchantWalletConfig, saveMerchantWalletConfig } from './src/lib/wallet-config.server';
import { getChainWatcherStatuses, startBlockchainMonitor } from './src/lib/ws-blockchain-monitor.server';
import { attachPaymentWebSocketHub } from './src/lib/ws-hub.server';

const appletConfigPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
const appletConfig = JSON.parse(fs.readFileSync(appletConfigPath, 'utf8')) as { projectId: string };
const firebaseProjectId = process.env['FIREBASE_PROJECT_ID'] || appletConfig.projectId;

const adminApp = getApps().length ? getApp() : initializeApp({ projectId: firebaseProjectId });
const adminAuth = getAuth(adminApp);

async function verifyBearerUser(req: express.Request) {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  if (!token) return null;
  try {
    return await adminAuth.verifyIdToken(token);
  } catch {
    return null;
  }
}

function isDecodedAdmin(decoded: DecodedIdToken | null): boolean {
  if (!decoded) return false;
  if (decoded['admin'] === true) return true;
  if (decoded.email_verified !== true || !decoded.email) return false;
  const extraAdmins = (process.env['ADMIN_EMAILS'] ?? '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  const allowed = new Set(['rrxoaky@gmail.com', ...extraAdmins]);
  return allowed.has(decoded.email.toLowerCase());
}

const prepareOrderSchema = z.object({
  email: z.string().trim().email().max(200),
  method: z.enum(PAYMENT_METHOD_KEYS),
  items: z
    .array(
      z.object({
        id: z.string().min(1).max(128),
        quantity: z.number().int().min(1).max(MAX_QUANTITY),
      }),
    )
    .min(1)
    .max(50),
  manualProducts: z
    .array(
      z.object({
        id: z.string().min(1).max(128),
        name: z.string().min(1).max(120),
        type: z.string().min(1).max(60),
        image_card: z.string().nullable(),
        image_render: z.string().nullable(),
        usd_price: z.number().nullable(),
        sold_out: z.boolean(),
        upcoming: z.boolean(),
        in_current_shop: z.boolean(),
        stock: z.number().nullable(),
        source: z.string(),
        hidden: z.boolean(),
      }),
    )
    .optional(),
  couponCode: z.string().trim().max(40).optional().default(''),
});

const txSubmitSchema = z.object({
  txId: z.string().trim().min(16).max(160),
});

const linkOrderSchema = z.object({
  orderId: z.string().trim().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
});

const adminReviewSchema = z.object({
  decision: z.enum(['approve', 'reject']),
  note: z.string().trim().max(500).default(''),
});

const walletConfigSchema = z.object({
  addresses: z.object({
    USDT: z.string().trim().max(128).optional().default(''),
    BTC: z.string().trim().max(128).optional().default(''),
    ETH: z.string().trim().max(128).optional().default(''),
    LTC: z.string().trim().max(128).optional().default(''),
    SOL: z.string().trim().max(128).optional().default(''),
    USDC: z.string().trim().max(128).optional().default(''),
  }),
  liveApproved: z.boolean(),
  checkoutMode: z.enum(['auto', 'sandbox_test']).optional().default('auto'),
});

const withdrawSchema = z.object({
  currency: z.enum(PAYMENT_METHOD_KEYS),
  amountCrypto: z.number().finite().positive().max(1_000_000_000),
  destinationAddress: z.string().trim().min(10).max(128),
  scope: z.enum(['live', 'test']).optional(),
});

async function startServer() {
  const app = express();
  const port = 3000;

  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req, res) => {
    const paymentStatus = getPaymentSystemStatus();
    res.json({
      ok: true,
      service: 'decors-market',
      historyKeyConfigured: Boolean(process.env['ITEMSHOP_API_KEY']),
      paymentGatewayMode: paymentStatus.mode,
    });
  });

  // Public gateway readiness summary (exposes zero secrets)
  app.get('/api/payments/config', (_req, res) => {
    res.json({ ok: true, config: getPaymentSystemStatus() });
  });

  app.get('/api/payments/rates', (_req, res) => {
    res.json({ ok: true, rates: getLiveRatesSnapshot() });
  });

  // Live Itemshop.gg catalogue (cached server-side with ETag + ProfileCord price enrichment)
  app.get('/api/catalog/live', async (req, res) => {
    const wantForce = req.query['force'] === '1';
    if (wantForce) {
      const decoded = await verifyBearerUser(req);
      if (!isDecodedAdmin(decoded)) {
        res.status(403).json({ ok: false, error: 'Admin authorization required for forced sync.' });
        return;
      }
    }
    const payload = await getLiveShopCatalogue(wantForce);
    res.json({
      ok: true,
      items: payload.items,
      sync: payload.sync,
      lastLog: payload.lastLog,
      historyKeyConfigured: Boolean(process.env['ITEMSHOP_API_KEY']),
    });
  });

  // Historical shop dates & day snapshots (requires server-side ITEMSHOP_API_KEY)
  app.get('/api/history/dates', async (_req, res) => {
    const result = await fetchHistoryDates();
    res.json(result);
  });

  app.get('/api/history/day/:date', async (req, res) => {
    const parsed = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).safeParse(req.params['date']);
    if (!parsed.success) {
      res.status(400).json({ ok: false, reason: 'invalid_date' });
      return;
    }
    const result = await fetchHistoryDay(parsed.data);
    res.json(result);
  });

  // Server-authoritative coupon validation (e.g. admin-only DIDDY code)
  app.post('/api/coupons/validate', async (req, res) => {
    const decoded = await verifyBearerUser(req);
    if (!decoded) {
      res.status(401).json({ ok: false, error: 'Sign in to apply a coupon code.' });
      return;
    }
    const rawCode = typeof req.body?.code === 'string' ? req.body.code.trim().toUpperCase() : '';
    if (!rawCode) {
      res.status(400).json({ ok: false, error: 'Enter a coupon code.' });
      return;
    }
    if (rawCode !== 'DIDDY') {
      res.status(400).json({ ok: false, error: 'Invalid coupon code.' });
      return;
    }
    if (!isDecodedAdmin(decoded)) {
      res.status(403).json({
        ok: false,
        error: 'Coupon code DIDDY is restricted to verified store administrators.',
      });
      return;
    }
    res.json({
      ok: true,
      code: 'DIDDY',
      unitPriceUsd: 0.1,
      label: 'Admin override · $0.10 per decoration',
    });
  });

  // Server-authoritative order pricing & real provider invoice creation
  app.post('/api/orders/prepare', async (req, res) => {
    const decoded = await verifyBearerUser(req);
    if (!decoded) {
      res.status(401).json({ ok: false, error: 'Sign in to place an order.' });
      return;
    }
    const parsed = prepareOrderSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ ok: false, error: 'Invalid order payload.' });
      return;
    }

    const catalogue = await getLiveShopCatalogue(false);
    type PriceRow = {
      id: string;
      name: string;
      type: string;
      image_card: string | null;
      image_render: string | null;
      usd_price: number | null;
      sold_out: boolean;
      upcoming: boolean;
      in_current_shop: boolean;
      stock: number | null;
      source: string;
      hidden: boolean;
    };
    const mergedMap = new Map<string, PriceRow>(
      catalogue.items.map((p) => [
        p.id,
        {
          id: p.id,
          name: p.name,
          type: p.type,
          image_card: p.image_card,
          image_render: p.image_render,
          usd_price: p.usd_price,
          sold_out: p.sold_out,
          upcoming: p.upcoming,
          in_current_shop: p.in_current_shop,
          stock: null,
          source: p.source,
          hidden: false,
        },
      ]),
    );
    for (const overrideItem of parsed.data.manualProducts ?? []) {
      mergedMap.set(overrideItem.id, overrideItem);
    }

    const priced = priceOrder(parsed.data.items, [...mergedMap.values()], {
      couponCode: parsed.data.couponCode,
      isAdmin: isDecodedAdmin(decoded),
    });
    if (!priced.ok) {
      res.status(priced.statusCode ?? 400).json({ ok: false, error: priced.error });
      return;
    }

    const orderNumber = makeReference('DCR');
    const summaryNames = priced.lines.map((l) => `${l.name} x${l.quantity}`).join(', ');
    const couponTag = priced.appliedCoupon ? ` [Coupon: ${priced.appliedCoupon}]` : '';
    try {
      const created = await createInvoiceForOrder({
        orderNumber,
        userId: decoded.uid,
        customerEmail: parsed.data.email,
        amountUsd: priced.total,
        method: parsed.data.method,
        description: `Decors ${orderNumber}${couponTag}: ${summaryNames}`,
      });

      if (!created.ok) {
        res.status(503).json({
          ok: false,
          code: created.code,
          error: created.error,
          gatewayConfig: getPaymentSystemStatus(),
        });
        return;
      }

      res.json({
        ok: true,
        orderNumber,
        totalUsd: priced.total,
        lines: priced.lines,
        appliedCoupon: priced.appliedCoupon,
        invoice: created.invoice,
      });
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to create invoice with payment provider.',
      });
    }
  });

  // Bind Firestore orderId to created invoice
  app.post('/api/payments/invoices/:invoiceId/link-order', async (req, res) => {
    const decoded = await verifyBearerUser(req);
    if (!decoded) {
      res.status(401).json({ ok: false, error: 'Authentication required.' });
      return;
    }
    const parsed = linkOrderSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ ok: false, error: 'Invalid orderId.' });
      return;
    }
    const updated = await linkOrderIdToInvoice(req.params['invoiceId'] ?? '', decoded.uid, parsed.data.orderId);
    if (!updated) {
      res.status(404).json({ ok: false, error: 'Invoice not found or access denied.' });
      return;
    }
    res.json({ ok: true, invoice: updated });
  });

  // Authoritative invoice & timestamp verification lookup for an order
  app.get('/api/payments/orders/:orderNumber', async (req, res) => {
    const decoded = await verifyBearerUser(req);
    if (!decoded) {
      res.status(401).json({ ok: false, error: 'Authentication required.' });
      return;
    }
    const orderNumber = String(req.params['orderNumber'] ?? '').trim();
    const { invoice, auditLogs } = findInvoiceByOrderNumber(orderNumber);
    if (!invoice) {
      res.status(404).json({ ok: false, error: 'No payment invoice recorded for this order.' });
      return;
    }
    if (invoice.userId !== decoded.uid && !isDecodedAdmin(decoded)) {
      res.status(403).json({ ok: false, error: 'Access denied.' });
      return;
    }
    res.json({ ok: true, invoice, auditLogs });
  });

  // Customer submits transaction ID -> server validates format, blocks duplicates, checks blockchain timestamp & provider
  app.post('/api/payments/invoices/:invoiceId/tx', async (req, res) => {
    const decoded = await verifyBearerUser(req);
    if (!decoded) {
      res.status(401).json({ ok: false, error: 'Authentication required.' });
      return;
    }
    const parsed = txSubmitSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ ok: false, error: 'Please enter a valid transaction ID.' });
      return;
    }
    const result = await submitTxIdAndVerify({
      invoiceId: String(req.params['invoiceId'] ?? ''),
      actorUid: decoded.uid,
      isAdmin: isDecodedAdmin(decoded),
      rawTxId: parsed.data.txId,
    });
    if (!result.ok) {
      res.status(result.statusCode).json({ ok: false, error: result.error });
      return;
    }
    res.json({ ok: true, invoice: result.invoice });
  });

  // Independent server-side payment & blockchain timestamp re-verification
  app.post('/api/payments/invoices/:invoiceId/verify', async (req, res) => {
    const decoded = await verifyBearerUser(req);
    if (!decoded) {
      res.status(401).json({ ok: false, error: 'Authentication required.' });
      return;
    }
    const result = await verifyInvoiceNow({
      invoiceId: String(req.params['invoiceId'] ?? ''),
      actorUid: decoded.uid,
      isAdmin: isDecodedAdmin(decoded),
    });
    if (!result.ok) {
      res.status(result.statusCode).json({ ok: false, error: result.error });
      return;
    }
    res.json({ ok: true, invoice: result.invoice });
  });

  // Sandbox test simulation for test-only invoices (authenticated invoice owner or admin)
  app.post('/api/payments/invoices/:invoiceId/simulate-test', async (req, res) => {
    const decoded = await verifyBearerUser(req);
    if (!decoded) {
      res.status(401).json({ ok: false, error: 'Authentication required.' });
      return;
    }
    const result = await simulateTestConfirmation({
      invoiceId: String(req.params['invoiceId'] ?? ''),
      actorUid: decoded.uid,
      isAdmin: isDecodedAdmin(decoded),
    });
    if (!result.ok) {
      res.status(result.statusCode).json({ ok: false, error: result.error });
      return;
    }
    res.json({ ok: true, invoice: result.invoice });
  });

  // NOWPayments IPN webhook listener (strict HMAC-SHA512 x-nowpayments-sig verification)
  app.post('/api/webhooks/payments/nowpayments', async (req, res) => {
    const result = await handleProviderWebhook({
      body: req.body,
      headers: req.headers,
    });
    if (!result.ok) {
      res.status(result.statusCode).json({ ok: false, error: result.error });
      return;
    }
    res.status(200).json({ ok: true });
  });

  // Admin payment dashboard endpoints
  app.get('/api/admin/payments', async (req, res) => {
    const decoded = await verifyBearerUser(req);
    if (!isDecodedAdmin(decoded)) {
      res.status(403).json({ ok: false, error: 'Admin authorization required.' });
      return;
    }
    const rawStatus = typeof req.query['status'] === 'string' ? req.query['status'].trim() : '';
    const rawCurrency = typeof req.query['currency'] === 'string' ? req.query['currency'].trim().toUpperCase() : '';
    const status = (INVOICE_STATUS_KEYS as readonly string[]).includes(rawStatus) ? rawStatus : '';
    const currency = (PAYMENT_METHOD_KEYS as readonly string[]).includes(rawCurrency) ? rawCurrency : '';

    const snapshot = listInvoicesSnapshot({
      status: status || undefined,
      currency: currency || undefined,
    });
    res.json({
      ok: true,
      config: getPaymentSystemStatus(),
      walletConfig: getMerchantWalletConfig(),
      watchers: getChainWatcherStatuses(),
      invoices: snapshot.invoices,
      auditLogs: snapshot.auditLogs,
    });
  });

  app.post('/api/admin/payments/wallets', async (req, res) => {
    const decoded = await verifyBearerUser(req);
    if (!decoded || !isDecodedAdmin(decoded)) {
      res.status(403).json({ ok: false, error: 'Admin authorization required.' });
      return;
    }
    const parsed = walletConfigSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ ok: false, error: 'Invalid wallet address configuration payload.' });
      return;
    }
    const saved = saveMerchantWalletConfig({
      addresses: parsed.data.addresses,
      liveApproved: parsed.data.liveApproved,
      checkoutMode: parsed.data.checkoutMode,
      adminUid: decoded.uid,
    });
    if (!saved.ok) {
      res.status(400).json({ ok: false, error: saved.error });
      return;
    }

    const configuredCoins = PAYMENT_METHOD_KEYS.filter((k) => Boolean(saved.config.addresses[k]));
    await withLedgerLock((_ledger, helpers) => {
      helpers.appendAudit({
        invoiceId: 'wallet-config',
        orderNumber: 'ADMIN',
        action: 'wallet_config_updated',
        actor: decoded.uid,
        statusAfter: null,
        txId: null,
        note: `Updated checkoutMode=${saved.config.checkoutMode}, wallets (${configuredCoins.join(', ') || 'none'}) · liveApproved=${saved.config.liveApproved}`,
        details: {
          configuredCount: configuredCoins.length,
          liveApproved: saved.config.liveApproved,
          checkoutMode: saved.config.checkoutMode,
        },
      });
    });

    res.json({
      ok: true,
      walletConfig: saved.config,
      config: getPaymentSystemStatus(),
    });
  });

  // Owner Wallet & Withdraw endpoints (Admin-only)
  app.get('/api/admin/wallet', async (req, res) => {
    const decoded = await verifyBearerUser(req);
    if (!decoded || !isDecodedAdmin(decoded)) {
      res.status(403).json({ ok: false, error: 'Admin authorization required.' });
      return;
    }
    const config = getPaymentSystemStatus();
    const rawScope = typeof req.query['scope'] === 'string' ? req.query['scope'].trim().toLowerCase() : '';
    const scope: 'live' | 'test' =
      rawScope === 'test' || rawScope === 'live'
        ? rawScope
        : config.mode === 'sandbox_test'
          ? 'test'
          : 'live';

    const { balances, withdrawals } = await computeOwnerBalances(scope);
    res.json({
      ok: true,
      scope,
      config,
      walletConfig: getMerchantWalletConfig(),
      balances,
      withdrawals,
      rates: getLiveRatesSnapshot(),
    });
  });

  app.post('/api/admin/wallet/withdraw', async (req, res) => {
    const decoded = await verifyBearerUser(req);
    if (!decoded || !isDecodedAdmin(decoded)) {
      res.status(403).json({ ok: false, error: 'Admin authorization required.' });
      return;
    }
    const parsed = withdrawSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ ok: false, error: 'Invalid withdrawal payload. Check coin, amount, and address.' });
      return;
    }
    const config = getPaymentSystemStatus();
    const scope = parsed.data.scope ?? (config.mode === 'sandbox_test' ? 'test' : 'live');
    const result = await requestOwnerWithdrawal({
      adminUid: decoded.uid,
      currency: parsed.data.currency,
      amountCrypto: parsed.data.amountCrypto,
      destinationAddress: parsed.data.destinationAddress,
      scope,
    });
    if (!result.ok) {
      res.status(result.statusCode).json({ ok: false, error: result.error });
      return;
    }
    res.json({
      ok: true,
      scope,
      withdrawal: result.withdrawal,
      balances: result.balances,
    });
  });

  app.post('/api/admin/payments/:invoiceId/review', async (req, res) => {
    const decoded = await verifyBearerUser(req);
    if (!decoded || !isDecodedAdmin(decoded)) {
      res.status(403).json({ ok: false, error: 'Admin authorization required.' });
      return;
    }
    const parsed = adminReviewSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ ok: false, error: 'Invalid review payload.' });
      return;
    }
    const result = await adminReviewInvoice({
      invoiceId: String(req.params['invoiceId'] ?? ''),
      adminUid: decoded.uid,
      decision: parsed.data.decision,
      note: parsed.data.note,
    });
    if (!result.ok) {
      res.status(result.statusCode).json({ ok: false, error: result.error });
      return;
    }
    res.json({ ok: true, invoice: result.invoice });
  });

  // Verify token & report server-verified claims
  app.get('/api/auth/claims', async (req, res) => {
    const decoded = await verifyBearerUser(req);
    if (!decoded) {
      res.status(401).json({ ok: false });
      return;
    }
    res.json({
      ok: true,
      uid: decoded.uid,
      email: decoded.email ?? null,
      emailVerified: Boolean(decoded.email_verified),
      isAdminClaim: isDecodedAdmin(decoded),
    });
  });

  if (process.env['NODE_ENV'] !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const server = http.createServer(app);

  attachPaymentWebSocketHub({
    server,
    verifyToken: (token) => adminAuth.verifyIdToken(token).catch(() => null),
    isAdminToken: isDecodedAdmin,
  });

  startLivePriceFeed();
  startBlockchainMonitor(async (invoiceId) => {
    await verifyInvoiceNow({
      invoiceId,
      actorUid: 'ws-monitor',
      isAdmin: true,
    });
  });

  server.listen(port, '0.0.0.0', () => {
    console.log(`Decors server listening on http://localhost:${port}`);
  });
}

void startServer();
