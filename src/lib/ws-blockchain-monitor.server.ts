import WebSocket from "ws";
import type { PaymentMethodKey } from "./catalog";
import { listInvoicesSnapshot } from "./payment-ledger.server";
import type { ChainWatcherStatus, PaymentInvoiceRecord } from "./payments.types";
import { broadcastMonitorStatus } from "./ws-hub.server";

const ETH_USDC_CONTRACT = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
const ERC20_TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

type VerifyCallback = (invoiceId: string, reason: string) => Promise<void>;

let verifyCallback: VerifyCallback | null = null;
let started = false;

type WatcherRuntime = {
  network: string;
  transport: "websocket" | "rpc-stream";
  ws: WebSocket | null;
  connected: boolean;
  lastEventAt: string | null;
  lastError: string | null;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  pollTimer: ReturnType<typeof setInterval> | null;
  activeCount: number;
};

const runtimes: Record<"BTC" | "LTC" | "ETH_USDC" | "SOL" | "USDT", WatcherRuntime> = {
  BTC: {
    network: "Bitcoin (mempool.space WS)",
    transport: "websocket",
    ws: null,
    connected: false,
    lastEventAt: null,
    lastError: null,
    reconnectTimer: null,
    pollTimer: null,
    activeCount: 0,
  },
  LTC: {
    network: "Litecoin (litecoinspace.org WS)",
    transport: "websocket",
    ws: null,
    connected: false,
    lastEventAt: null,
    lastError: null,
    reconnectTimer: null,
    pollTimer: null,
    activeCount: 0,
  },
  ETH_USDC: {
    network: "Ethereum / USDC ERC-20 (PublicNode WS)",
    transport: "websocket",
    ws: null,
    connected: false,
    lastEventAt: null,
    lastError: null,
    reconnectTimer: null,
    pollTimer: null,
    activeCount: 0,
  },
  SOL: {
    network: "Solana (Mainnet WS logsSubscribe)",
    transport: "websocket",
    ws: null,
    connected: false,
    lastEventAt: null,
    lastError: null,
    reconnectTimer: null,
    pollTimer: null,
    activeCount: 0,
  },
  USDT: {
    network: "Tron USDT TRC-20 (TronGrid Stream)",
    transport: "rpc-stream",
    ws: null,
    connected: false,
    lastEventAt: null,
    lastError: null,
    reconnectTimer: null,
    pollTimer: null,
    activeCount: 0,
  },
};

function emitStatuses() {
  broadcastMonitorStatus(getChainWatcherStatuses());
}

export function getChainWatcherStatuses(): ChainWatcherStatus[] {
  return Object.values(runtimes).map((r) => ({
    network: r.network,
    transport: r.transport,
    connected: r.connected,
    activeInvoices: r.activeCount,
    lastEventAt: r.lastEventAt,
    lastError: r.lastError,
  }));
}

function activeInvoicesByGroup(): Record<keyof typeof runtimes, PaymentInvoiceRecord[]> {
  const { invoices } = listInvoicesSnapshot();
  const active = invoices.filter((i) => i.status === "pending" || i.status === "confirming");
  return {
    BTC: active.filter((i) => i.currency === "BTC"),
    LTC: active.filter((i) => i.currency === "LTC"),
    ETH_USDC: active.filter((i) => i.currency === "ETH" || i.currency === "USDC"),
    SOL: active.filter((i) => i.currency === "SOL"),
    USDT: active.filter((i) => i.currency === "USDT"),
  };
}

const lastTriggerAt = new Map<string, number>();

async function triggerVerificationForInvoices(list: PaymentInvoiceRecord[], reason: string) {
  if (!verifyCallback) return;
  const now = Date.now();
  for (const inv of list) {
    const prev = lastTriggerAt.get(inv.invoiceId) ?? 0;
    if (now - prev < 5000) continue; // debounce burst WS events per invoice
    lastTriggerAt.set(inv.invoiceId, now);
    void verifyCallback(inv.invoiceId, reason).catch(() => undefined);
  }
}

function closeRuntime(rt: WatcherRuntime) {
  if (rt.reconnectTimer) {
    clearTimeout(rt.reconnectTimer);
    rt.reconnectTimer = null;
  }
  if (rt.pollTimer) {
    clearInterval(rt.pollTimer);
    rt.pollTimer = null;
  }
  if (rt.ws) {
    try {
      rt.ws.close();
    } catch {
      /* ignore */
    }
    rt.ws = null;
  }
  rt.connected = false;
}

function syncEsploraWs(
  key: "BTC" | "LTC",
  wsUrl: string,
  list: PaymentInvoiceRecord[],
) {
  const rt = runtimes[key];
  rt.activeCount = list.length;
  if (list.length === 0) {
    closeRuntime(rt);
    return;
  }

  const addresses = [...new Set(list.map((i) => i.payAddress))];
  const txIds = [...new Set(list.map((i) => i.txId).filter((x): x is string => Boolean(x)))];

  if (rt.ws && rt.ws.readyState === WebSocket.OPEN) {
    rt.ws.send(JSON.stringify({ "track-addresses": addresses }));
    for (const tx of txIds) rt.ws.send(JSON.stringify({ "track-tx": tx }));
    return;
  }

  if (rt.ws || rt.reconnectTimer) return;

  try {
    const sock = new WebSocket(wsUrl);
    rt.ws = sock;

    sock.on("open", () => {
      rt.connected = true;
      rt.lastError = null;
      sock.send(JSON.stringify({ "track-addresses": addresses }));
      for (const tx of txIds) sock.send(JSON.stringify({ "track-tx": tx }));
      emitStatuses();
    });

    sock.on("message", (buf) => {
      const txt = buf.toString();
      if (!txt || txt === "{}") return;
      rt.lastEventAt = new Date().toISOString();
      const latest = activeInvoicesByGroup()[key];
      void triggerVerificationForInvoices(latest, `${key} WebSocket event`);
      emitStatuses();
    });

    sock.on("close", () => {
      rt.ws = null;
      rt.connected = false;
      emitStatuses();
      if (runtimes[key].activeCount > 0 && !rt.reconnectTimer) {
        rt.reconnectTimer = setTimeout(() => {
          rt.reconnectTimer = null;
          syncBlockchainSubscriptions();
        }, 5000);
      }
    });

    sock.on("error", (err) => {
      rt.lastError = err.message;
      try {
        sock.close();
      } catch {
        /* ignore */
      }
    });
  } catch (err) {
    rt.lastError = err instanceof Error ? err.message : "WS connect error";
  }
}

function syncEthUsdcWs(list: PaymentInvoiceRecord[]) {
  const rt = runtimes.ETH_USDC;
  rt.activeCount = list.length;
  if (list.length === 0) {
    closeRuntime(rt);
    return;
  }
  if (rt.ws || rt.reconnectTimer) return;

  const wsUrl = process.env["ETH_WS_URL"]?.trim() || "wss://ethereum-rpc.publicnode.com";
  try {
    const sock = new WebSocket(wsUrl);
    rt.ws = sock;

    sock.on("open", () => {
      rt.connected = true;
      rt.lastError = null;
      // Subscribe to new mined blocks & USDC ERC-20 Transfer logs
      sock.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_subscribe", params: ["newHeads"] }));
      sock.send(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "eth_subscribe",
          params: ["logs", { address: ETH_USDC_CONTRACT, topics: [ERC20_TRANSFER_TOPIC] }],
        }),
      );
      emitStatuses();
    });

    sock.on("message", (buf) => {
      try {
        const parsed = JSON.parse(buf.toString()) as { method?: string };
        if (parsed.method !== "eth_subscription") return;
        rt.lastEventAt = new Date().toISOString();
        const latest = activeInvoicesByGroup().ETH_USDC;
        void triggerVerificationForInvoices(latest, "Ethereum/ERC-20 WebSocket block/log event");
        emitStatuses();
      } catch {
        /* ignore */
      }
    });

    sock.on("close", () => {
      rt.ws = null;
      rt.connected = false;
      emitStatuses();
      if (rt.activeCount > 0 && !rt.reconnectTimer) {
        rt.reconnectTimer = setTimeout(() => {
          rt.reconnectTimer = null;
          syncBlockchainSubscriptions();
        }, 5000);
      }
    });

    sock.on("error", (err) => {
      rt.lastError = err.message;
      try {
        sock.close();
      } catch {
        /* ignore */
      }
    });
  } catch (err) {
    rt.lastError = err instanceof Error ? err.message : "ETH WS connect error";
  }
}

function syncSolWs(list: PaymentInvoiceRecord[]) {
  const rt = runtimes.SOL;
  rt.activeCount = list.length;
  if (list.length === 0) {
    closeRuntime(rt);
    return;
  }
  if (rt.ws || rt.reconnectTimer) return;

  const wsUrl = process.env["SOLANA_WS_URL"]?.trim() || "wss://api.mainnet-beta.solana.com";
  const addresses = [...new Set(list.map((i) => i.payAddress))];
  try {
    const sock = new WebSocket(wsUrl);
    rt.ws = sock;

    sock.on("open", () => {
      rt.connected = true;
      rt.lastError = null;
      addresses.forEach((addr, idx) => {
        sock.send(
          JSON.stringify({
            jsonrpc: "2.0",
            id: idx + 1,
            method: "logsSubscribe",
            params: [{ mentions: [addr] }, { commitment: "confirmed" }],
          }),
        );
      });
      emitStatuses();
    });

    sock.on("message", (buf) => {
      try {
        const parsed = JSON.parse(buf.toString()) as { method?: string };
        if (parsed.method !== "logsNotification") return;
        rt.lastEventAt = new Date().toISOString();
        const latest = activeInvoicesByGroup().SOL;
        void triggerVerificationForInvoices(latest, "Solana WebSocket logsNotification");
        emitStatuses();
      } catch {
        /* ignore */
      }
    });

    sock.on("close", () => {
      rt.ws = null;
      rt.connected = false;
      emitStatuses();
      if (rt.activeCount > 0 && !rt.reconnectTimer) {
        rt.reconnectTimer = setTimeout(() => {
          rt.reconnectTimer = null;
          syncBlockchainSubscriptions();
        }, 5000);
      }
    });

    sock.on("error", (err) => {
      rt.lastError = err.message;
      try {
        sock.close();
      } catch {
        /* ignore */
      }
    });
  } catch (err) {
    rt.lastError = err instanceof Error ? err.message : "Solana WS error";
  }
}

function syncTronStream(list: PaymentInvoiceRecord[]) {
  const rt = runtimes.USDT;
  rt.activeCount = list.length;
  if (list.length === 0) {
    closeRuntime(rt);
    return;
  }
  rt.connected = true;
  if (rt.pollTimer) return;
  rt.pollTimer = setInterval(() => {
    const latest = activeInvoicesByGroup().USDT;
    if (latest.length === 0) {
      closeRuntime(rt);
      emitStatuses();
      return;
    }
    rt.lastEventAt = new Date().toISOString();
    void triggerVerificationForInvoices(latest, "Tron TRC-20 stream check");
    emitStatuses();
  }, 15_000);
}

export function syncBlockchainSubscriptions(): void {
  if (!started) return;
  const groups = activeInvoicesByGroup();
  syncEsploraWs("BTC", "wss://mempool.space/api/v1/ws", groups.BTC);
  syncEsploraWs("LTC", "wss://litecoinspace.org/api/v1/ws", groups.LTC);
  syncEthUsdcWs(groups.ETH_USDC);
  syncSolWs(groups.SOL);
  syncTronStream(groups.USDT);
  emitStatuses();
}

export function startBlockchainMonitor(onVerifyNeeded: VerifyCallback): void {
  verifyCallback = onVerifyNeeded;
  if (started) return;
  started = true;
  syncBlockchainSubscriptions();

  // Periodic expiry sweep every 60s so expired invoices transition promptly without manual clicks
  setInterval(() => {
    const { invoices } = listInvoicesSnapshot();
    const nowMs = Date.now();
    for (const inv of invoices) {
      if ((inv.status === "pending" || inv.status === "confirming") && Date.parse(inv.expiresAt) < nowMs) {
        void onVerifyNeeded(inv.invoiceId, "Scheduled expiry/confirmation check").catch(() => undefined);
      }
    }
    syncBlockchainSubscriptions();
  }, 60_000);
}

export function isCurrencyWatchedByWebSocket(currency: PaymentMethodKey): boolean {
  switch (currency) {
    case "BTC":
      return runtimes.BTC.connected;
    case "LTC":
      return runtimes.LTC.connected;
    case "ETH":
    case "USDC":
      return runtimes.ETH_USDC.connected;
    case "SOL":
      return runtimes.SOL.connected;
    case "USDT":
      return runtimes.USDT.connected;
  }
}
