import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  PaymentAuditAction,
  PaymentAuditLogRecord,
  PaymentInvoiceRecord,
  PaymentInvoiceStatus,
  WithdrawalRecord,
} from "./payments.types";

type LedgerStoreData = {
  invoices: Record<string, PaymentInvoiceRecord>;
  /** Maps normalized txId -> invoiceId to strictly enforce single-use transactions. */
  txIndex: Record<string, string>;
  withdrawals: Record<string, WithdrawalRecord>;
  auditLogs: PaymentAuditLogRecord[];
};

const DEFAULT_LEDGER_PATH = path.resolve(process.cwd(), ".data", "payment-ledger.json");

function resolveLedgerPath(): string {
  return process.env["PAYMENT_LEDGER_PATH"]?.trim() || DEFAULT_LEDGER_PATH;
}

function emptyLedger(): LedgerStoreData {
  return { invoices: {}, txIndex: {}, withdrawals: {}, auditLogs: [] };
}

function loadLedgerSync(): LedgerStoreData {
  const filePath = resolveLedgerPath();
  try {
    if (!fs.existsSync(filePath)) return emptyLedger();
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<LedgerStoreData>;
    return {
      invoices: parsed.invoices ?? {},
      txIndex: parsed.txIndex ?? {},
      withdrawals: parsed.withdrawals ?? {},
      auditLogs: Array.isArray(parsed.auditLogs) ? parsed.auditLogs : [],
    };
  } catch {
    return emptyLedger();
  }
}

function saveLedgerSync(data: LedgerStoreData): void {
  const filePath = resolveLedgerPath();
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), "utf8");
  fs.renameSync(tmpPath, filePath);
}

let queue: Promise<unknown> = Promise.resolve();

export function withLedgerLock<T>(fn: (ledger: LedgerStoreData, helpers: LedgerHelpers) => Promise<T> | T): Promise<T> {
  const next = queue.then(async () => {
    const ledger = loadLedgerSync();
    let dirty = false;
    const helpers: LedgerHelpers = {
      markDirty() {
        dirty = true;
      },
      appendAudit(entry) {
        dirty = true;
        const record: PaymentAuditLogRecord = {
          id: `aud_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}`,
          timestamp: new Date().toISOString(),
          ...entry,
        };
        ledger.auditLogs.unshift(record);
        if (ledger.auditLogs.length > 5000) {
          ledger.auditLogs = ledger.auditLogs.slice(0, 5000);
        }
        return record;
      },
      bindTxId(invoiceId, txId) {
        const key = txId.trim().toLowerCase();
        const owner = ledger.txIndex[key];
        if (owner && owner !== invoiceId) {
          return { ok: false, existingInvoiceId: owner };
        }
        ledger.txIndex[key] = invoiceId;
        dirty = true;
        return { ok: true };
      },
      lookupTxOwner(txId) {
        return ledger.txIndex[txId.trim().toLowerCase()] ?? null;
      },
    };
    const result = await fn(ledger, helpers);
    if (dirty) {
      saveLedgerSync(ledger);
    }
    return result;
  });
  queue = next.catch(() => undefined);
  return next;
}

export type LedgerHelpers = {
  markDirty: () => void;
  appendAudit: (entry: {
    invoiceId: string;
    orderNumber: string;
    action: PaymentAuditAction;
    actor: string;
    statusAfter: PaymentInvoiceStatus | null;
    txId: string | null;
    note: string;
    details?: Record<string, string | number | boolean | null>;
  }) => PaymentAuditLogRecord;
  bindTxId: (invoiceId: string, txId: string) => { ok: true } | { ok: false; existingInvoiceId: string };
  lookupTxOwner: (txId: string) => string | null;
};

export function makeInvoiceId(): string {
  return `INV-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
}

export function makeWithdrawalId(): string {
  return `WDR-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
}

export function listWithdrawalsSnapshot(): WithdrawalRecord[] {
  const ledger = loadLedgerSync();
  return Object.values(ledger.withdrawals).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function listInvoicesSnapshot(filters?: { status?: string; currency?: string }): {
  invoices: PaymentInvoiceRecord[];
  auditLogs: PaymentAuditLogRecord[];
} {
  const ledger = loadLedgerSync();
  let invoices = Object.values(ledger.invoices).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  if (filters?.status) {
    invoices = invoices.filter((inv) => inv.status === filters.status);
  }
  if (filters?.currency) {
    invoices = invoices.filter((inv) => inv.currency === filters.currency);
  }
  return {
    invoices,
    auditLogs: ledger.auditLogs.slice(0, 250),
  };
}

export function findInvoiceByOrderNumber(orderNumber: string): {
  invoice: PaymentInvoiceRecord | null;
  auditLogs: PaymentAuditLogRecord[];
} {
  const ledger = loadLedgerSync();
  const inv = Object.values(ledger.invoices).find((i) => i.orderNumber === orderNumber) ?? null;
  const auditLogs = inv ? ledger.auditLogs.filter((l) => l.invoiceId === inv.invoiceId).slice(0, 50) : [];
  return { invoice: inv, auditLogs };
}

export function findInvoiceById(invoiceId: string): {
  invoice: PaymentInvoiceRecord | null;
  auditLogs: PaymentAuditLogRecord[];
} {
  const ledger = loadLedgerSync();
  const inv = ledger.invoices[invoiceId] ?? null;
  const auditLogs = inv ? ledger.auditLogs.filter((l) => l.invoiceId === inv.invoiceId).slice(0, 50) : [];
  return { invoice: inv, auditLogs };
}
