import fs from "node:fs";
import path from "node:path";
import { PAYMENT_METHOD_KEYS, type PaymentMethodKey } from "./catalog";
import type { MerchantWalletConfig, WalletAddressMap } from "./payments.types";

const DEFAULT_WALLET_CONFIG_PATH = path.resolve(process.cwd(), ".data", "wallet-config.json");

function resolveWalletConfigPath(): string {
  return process.env["WALLET_CONFIG_PATH"]?.trim() || DEFAULT_WALLET_CONFIG_PATH;
}

const ADDRESS_PATTERNS: Record<PaymentMethodKey, RegExp> = {
  USDT: /^T[1-9A-HJ-NP-Za-km-z]{33}$/,
  BTC: /^(bc1[a-z0-9]{25,62}|[13][a-km-zA-HJ-NP-Z1-9]{25,34})$/,
  ETH: /^0x[a-fA-F0-9]{40}$/,
  LTC: /^(ltc1[a-z0-9]{25,62}|[LM3][a-km-zA-HJ-NP-Z1-9]{25,34})$/,
  SOL: /^[1-9A-HJ-NP-Za-km-z]{32,44}$/,
  USDC: /^0x[a-fA-F0-9]{40}$/,
};

const PRIVATE_KEY_OR_SEED_GUARD = [
  /^[a-fA-F0-9]{64}$/,
  /^0x[a-fA-F0-9]{64}$/,
  /^(xprv|tprv|zprv|yprv|L[1-9A-HJ-NP-Za-km-z]{50}|K[1-9A-HJ-NP-Za-km-z]{50}|5[HJK][1-9A-HJ-NP-Za-km-z]{49})/,
];

export function validatePublicReceiveAddress(
  currency: PaymentMethodKey,
  rawAddress: string,
): { ok: true; address: string } | { ok: false; error: string } {
  const clean = rawAddress.trim();
  if (!clean) {
    return { ok: true, address: "" };
  }
  if (/\s/.test(clean)) {
    return { ok: false, error: `${currency} entry rejected: looks like multiple words or a seed phrase. Only paste a public receive address.` };
  }
  for (const guard of PRIVATE_KEY_OR_SEED_GUARD) {
    if (guard.test(clean)) {
      return { ok: false, error: `${currency} entry rejected: looks like a private key. Never paste private keys!` };
    }
  }
  if (!ADDRESS_PATTERNS[currency].test(clean)) {
    return { ok: false, error: `Invalid ${currency} public receive address format.` };
  }
  return { ok: true, address: clean };
}

function loadConfigFile(): MerchantWalletConfig {
  const filePath = resolveWalletConfigPath();
  try {
    if (!fs.existsSync(filePath)) {
      return { addresses: {}, liveApproved: false, checkoutMode: "sandbox_test", updatedAt: null, updatedBy: null };
    }
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<MerchantWalletConfig>;
    return {
      addresses: raw.addresses ?? {},
      liveApproved: Boolean(raw.liveApproved),
      checkoutMode: raw.checkoutMode === "auto" ? "auto" : "sandbox_test",
      updatedAt: raw.updatedAt ?? null,
      updatedBy: raw.updatedBy ?? null,
    };
  } catch {
    return { addresses: {}, liveApproved: false, checkoutMode: "sandbox_test", updatedAt: null, updatedBy: null };
  }
}

export function getMerchantWalletConfig(): MerchantWalletConfig {
  const saved = loadConfigFile();
  const merged: WalletAddressMap = { ...saved.addresses };

  // Allow optional env overrides if explicitly configured on server
  const envMap: Partial<Record<PaymentMethodKey, string | undefined>> = {
    USDT: process.env["WALLET_USDT_TRC20"],
    BTC: process.env["WALLET_BTC"],
    ETH: process.env["WALLET_ETH"],
    LTC: process.env["WALLET_LTC"],
    SOL: process.env["WALLET_SOL"],
    USDC: process.env["WALLET_USDC_ERC20"],
  };

  for (const key of PAYMENT_METHOD_KEYS) {
    const envVal = envMap[key]?.trim();
    if (envVal && validatePublicReceiveAddress(key, envVal).ok) {
      merged[key] = envVal;
    }
  }

  const liveApproved = saved.liveApproved || process.env["PAYMENT_LIVE_APPROVED"] === "true";
  return {
    addresses: merged,
    liveApproved,
    checkoutMode: saved.checkoutMode,
    updatedAt: saved.updatedAt,
    updatedBy: saved.updatedBy,
  };
}

export function saveMerchantWalletConfig(input: {
  addresses: WalletAddressMap;
  liveApproved: boolean;
  checkoutMode?: "auto" | "sandbox_test";
  adminUid: string;
}): { ok: true; config: MerchantWalletConfig } | { ok: false; error: string } {
  const cleanAddresses: WalletAddressMap = {};
  for (const key of PAYMENT_METHOD_KEYS) {
    const rawVal = input.addresses[key];
    if (typeof rawVal === "string" && rawVal.trim()) {
      const check = validatePublicReceiveAddress(key, rawVal);
      if (!check.ok) return check;
      if (check.address) cleanAddresses[key] = check.address;
    }
  }

  const next: MerchantWalletConfig = {
    addresses: cleanAddresses,
    liveApproved: Boolean(input.liveApproved),
    checkoutMode: input.checkoutMode === "sandbox_test" ? "sandbox_test" : "auto",
    updatedAt: new Date().toISOString(),
    updatedBy: input.adminUid,
  };

  const filePath = resolveWalletConfigPath();
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(next, null, 2), "utf8");
  fs.renameSync(tmpPath, filePath);

  return { ok: true, config: next };
}
