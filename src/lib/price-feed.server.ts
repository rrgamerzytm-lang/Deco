import WebSocket from "ws";
import type { PaymentMethodKey } from "./catalog";
import type { LiveRateEntry } from "./payments.types";

const COINBASE_WS_URL = "wss://ws-feed.exchange.coinbase.com";
const STALE_MS = 5 * 60 * 1000;

type Listener = (rates: Record<PaymentMethodKey, LiveRateEntry>) => void;

const rates: Record<PaymentMethodKey, LiveRateEntry> = {
  USDT: { currency: "USDT", usdPrice: 1, source: "usd-peg", updatedAt: new Date().toISOString() },
  USDC: { currency: "USDC", usdPrice: 1, source: "usd-peg", updatedAt: new Date().toISOString() },
  BTC: { currency: "BTC", usdPrice: 0, source: "uninitialized", updatedAt: "" },
  ETH: { currency: "ETH", usdPrice: 0, source: "uninitialized", updatedAt: "" },
  LTC: { currency: "LTC", usdPrice: 0, source: "uninitialized", updatedAt: "" },
  SOL: { currency: "SOL", usdPrice: 0, source: "uninitialized", updatedAt: "" },
};

const listeners = new Set<Listener>();
let ws: WebSocket | null = null;
let started = false;
let connected = false;
let lastWsUpdateAt: string | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectAttempt = 0;

function emitRates() {
  const snapshot = getLiveRatesSnapshot();
  for (const fn of listeners) {
    try {
      fn(snapshot);
    } catch {
      /* ignore subscriber errors */
    }
  }
}

function connectCoinbaseWs() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  try {
    ws = new WebSocket(COINBASE_WS_URL);
  } catch {
    scheduleReconnect();
    return;
  }

  ws.on("open", () => {
    connected = true;
    reconnectAttempt = 0;
    ws?.send(
      JSON.stringify({
        type: "subscribe",
        product_ids: ["BTC-USD", "ETH-USD", "LTC-USD", "SOL-USD"],
        channels: ["ticker"],
      }),
    );
  });

  ws.on("message", (buf) => {
    try {
      const msg = JSON.parse(buf.toString()) as { type?: string; product_id?: string; price?: string };
      if (msg.type !== "ticker" || !msg.product_id || !msg.price) return;
      const price = Number(msg.price);
      if (!Number.isFinite(price) || price <= 0) return;

      const coin = msg.product_id.split("-")[0] as PaymentMethodKey;
      if (coin !== "BTC" && coin !== "ETH" && coin !== "LTC" && coin !== "SOL") return;
      const nowIso = new Date().toISOString();
      rates[coin] = {
        currency: coin,
        usdPrice: price,
        source: "coinbase-ws",
        updatedAt: nowIso,
      };
      lastWsUpdateAt = nowIso;
      emitRates();
    } catch {
      /* ignore malformed tick */
    }
  });

  ws.on("close", () => {
    connected = false;
    ws = null;
    scheduleReconnect();
  });

  ws.on("error", () => {
    connected = false;
    try {
      ws?.close();
    } catch {
      /* ignore */
    }
  });
}

function scheduleReconnect() {
  if (!started || reconnectTimer) return;
  const delay = Math.min(30_000, 1500 * 2 ** Math.min(reconnectAttempt, 4));
  reconnectAttempt += 1;
  reconnectTimer = setTimeout(connectCoinbaseWs, delay);
}

export function startLivePriceFeed(): void {
  if (started) return;
  started = true;
  connectCoinbaseWs();
  // Warm initial spot prices immediately via public REST so first invoice is instant
  void warmSpotPrices();
}

async function fetchSpotFromCoinbaseRest(coin: "BTC" | "ETH" | "LTC" | "SOL"): Promise<number | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 6000);
  try {
    const res = await fetch(`https://api.coinbase.com/v2/prices/${coin}-USD/spot`, { signal: ctrl.signal });
    if (!res.ok) return null;
    const json = (await res.json()) as { data?: { amount?: string } };
    const val = Number(json.data?.amount ?? 0);
    return Number.isFinite(val) && val > 0 ? val : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function warmSpotPrices(): Promise<void> {
  const coins: ("BTC" | "ETH" | "LTC" | "SOL")[] = ["BTC", "ETH", "LTC", "SOL"];
  await Promise.all(
    coins.map(async (coin) => {
      if (rates[coin].usdPrice > 0) return;
      const spot = await fetchSpotFromCoinbaseRest(coin);
      if (spot != null) {
        const nowIso = new Date().toISOString();
        rates[coin] = { currency: coin, usdPrice: spot, source: "coinbase-spot", updatedAt: nowIso };
      }
    }),
  );
  emitRates();
}

export async function getLiveCryptoRateUsd(currency: PaymentMethodKey): Promise<LiveRateEntry> {
  if (currency === "USDT" || currency === "USDC") {
    return { currency, usdPrice: 1, source: "usd-peg", updatedAt: new Date().toISOString() };
  }

  const current = rates[currency];
  const ageMs = current.updatedAt ? Date.now() - Date.parse(current.updatedAt) : Infinity;
  if (current.usdPrice > 0 && ageMs < STALE_MS) {
    return current;
  }

  const spot = await fetchSpotFromCoinbaseRest(currency);
  if (spot != null) {
    const nowIso = new Date().toISOString();
    rates[currency] = { currency, usdPrice: spot, source: "coinbase-spot", updatedAt: nowIso };
    emitRates();
    return rates[currency];
  }

  if (current.usdPrice > 0) return current;
  throw new Error(`Live market rate for ${currency} is temporarily unavailable from WebSocket and spot feeds.`);
}

export function getLiveRatesSnapshot(): Record<PaymentMethodKey, LiveRateEntry> {
  return {
    USDT: { ...rates.USDT },
    USDC: { ...rates.USDC },
    BTC: { ...rates.BTC },
    ETH: { ...rates.ETH },
    LTC: { ...rates.LTC },
    SOL: { ...rates.SOL },
  };
}

export function getPriceFeedStatus() {
  return {
    connected,
    source: "wss://ws-feed.exchange.coinbase.com",
    lastUpdateAt: lastWsUpdateAt,
  };
}

export function onPriceRateUpdate(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
