import type http from "node:http";
import type { DecodedIdToken } from "firebase-admin/auth";
import { WebSocket, WebSocketServer } from "ws";
import type { PaymentMethodKey } from "./catalog";
import { findInvoiceByOrderNumber } from "./payment-ledger.server";
import type {
  ChainWatcherStatus,
  LiveRateEntry,
  PaymentAuditLogRecord,
  PaymentInvoiceRecord,
} from "./payments.types";
import { getLiveRatesSnapshot, onPriceRateUpdate } from "./price-feed.server";

type ClientSession = {
  ws: WebSocket;
  uid: string | null;
  isAdmin: boolean;
  subscribedOrders: Set<string>;
  subscribedAdmin: boolean;
};

const sessions = new Set<ClientSession>();
let wss: WebSocketServer | null = null;
let latestMonitorStatuses: ChainWatcherStatus[] = [];

function sendJson(ws: WebSocket, payload: unknown) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

export function attachPaymentWebSocketHub(params: {
  server: http.Server;
  verifyToken: (token: string) => Promise<DecodedIdToken | null>;
  isAdminToken: (decoded: DecodedIdToken | null) => boolean;
}): void {
  if (wss) return;
  wss = new WebSocketServer({ noServer: true });

  params.server.on("upgrade", (req, socket, head) => {
    const pathname = (req.url ?? "").split("?")[0];
    if (pathname !== "/ws/payments") return;

    wss?.handleUpgrade(req, socket, head, (clientWs) => {
      wss?.emit("connection", clientWs, req);
    });
  });

  wss.on("connection", (clientWs) => {
    const session: ClientSession = {
      ws: clientWs,
      uid: null,
      isAdmin: false,
      subscribedOrders: new Set(),
      subscribedAdmin: false,
    };
    sessions.add(session);

    // Send immediate public market rates + watcher connection health
    sendJson(clientWs, { type: "rates:update", rates: getLiveRatesSnapshot() });
    if (latestMonitorStatuses.length > 0) {
      sendJson(clientWs, { type: "monitor:status", watchers: latestMonitorStatuses });
    }

    clientWs.on("message", async (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as {
          type?: string;
          token?: string;
          orderNumber?: string;
          channel?: string;
        };

        if (msg.type === "ping") {
          sendJson(clientWs, { type: "pong", timestamp: new Date().toISOString() });
          return;
        }

        if (msg.type === "auth" && typeof msg.token === "string") {
          const decoded = await params.verifyToken(msg.token);
          if (!decoded) {
            sendJson(clientWs, { type: "auth:error", error: "Invalid authentication token." });
            return;
          }
          session.uid = decoded.uid;
          session.isAdmin = params.isAdminToken(decoded);

          if (msg.channel === "admin") {
            if (!session.isAdmin) {
              sendJson(clientWs, { type: "auth:error", error: "Admin authorization required." });
              return;
            }
            session.subscribedAdmin = true;
            sendJson(clientWs, { type: "auth:ok", channel: "admin" });
          }

          if (typeof msg.orderNumber === "string" && msg.orderNumber.trim()) {
            const orderNumber = msg.orderNumber.trim();
            const found = findInvoiceByOrderNumber(orderNumber);
            if (!found.invoice) {
              sendJson(clientWs, { type: "order:not_found", orderNumber });
              return;
            }
            if (found.invoice.userId !== decoded.uid && !session.isAdmin) {
              sendJson(clientWs, { type: "auth:error", error: "Access denied for this order." });
              return;
            }
            session.subscribedOrders.add(orderNumber);
            sendJson(clientWs, {
              type: "invoice:update",
              invoice: found.invoice,
              auditLogs: found.auditLogs,
            });
          }
        }
      } catch {
        /* ignore malformed ws message */
      }
    });

    clientWs.on("close", () => {
      sessions.delete(session);
    });
  });

  onPriceRateUpdate((rates) => {
    broadcastRates(rates);
  });
}

export function broadcastRates(rates: Record<PaymentMethodKey, LiveRateEntry>) {
  const payload = JSON.stringify({ type: "rates:update", rates });
  for (const s of sessions) {
    if (s.ws.readyState === WebSocket.OPEN) {
      s.ws.send(payload);
    }
  }
}

export function broadcastInvoiceUpdate(invoice: PaymentInvoiceRecord, auditLog?: PaymentAuditLogRecord | null) {
  const orderMsg = JSON.stringify({
    type: "invoice:update",
    invoice,
    auditLog: auditLog ?? null,
  });
  for (const s of sessions) {
    if (s.ws.readyState !== WebSocket.OPEN) continue;
    if (s.subscribedAdmin || s.subscribedOrders.has(invoice.orderNumber)) {
      s.ws.send(orderMsg);
    }
  }
}

export function broadcastMonitorStatus(watchers: ChainWatcherStatus[]) {
  latestMonitorStatuses = watchers;
  const payload = JSON.stringify({ type: "monitor:status", watchers });
  for (const s of sessions) {
    if (s.ws.readyState === WebSocket.OPEN && (s.subscribedAdmin || s.subscribedOrders.size > 0)) {
      s.ws.send(payload);
    }
  }
}
