import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useAuth } from "./auth";
import type { PaymentMethodKey } from "./catalog";
import { auth } from "./firebase";
import type {
  ChainWatcherStatus,
  LiveRateEntry,
  PaymentInvoiceRecord,
} from "./payments.types";

type ServerWsMessage =
  | { type: "rates:update"; rates: Record<PaymentMethodKey, LiveRateEntry> }
  | { type: "monitor:status"; watchers: ChainWatcherStatus[] }
  | { type: "invoice:update"; invoice: PaymentInvoiceRecord }
  | { type: "pong"; timestamp: string };

export function usePaymentWebSocket(options?: {
  orderNumber?: string | null;
  channel?: "admin" | null;
}) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [connected, setConnected] = useState(false);
  const [rates, setRates] = useState<Partial<Record<PaymentMethodKey, LiveRateEntry>>>({});
  const [watchers, setWatchers] = useState<ChainWatcherStatus[]>([]);
  const [latestInvoice, setLatestInvoice] = useState<PaymentInvoiceRecord | null>(null);
  const wsRef = useRef<WebSocket | null>(null);

  const orderNumber = options?.orderNumber?.trim() || null;
  const channel = options?.channel ?? null;

  useEffect(() => {
    if (typeof window === "undefined") return;

    let closed = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let pingTimer: ReturnType<typeof setInterval> | null = null;
    let attempt = 0;

    const sendAuth = async (sock: WebSocket) => {
      if (sock.readyState !== WebSocket.OPEN) return;
      if (!user || (!orderNumber && !channel)) return;
      try {
        const token = await auth.currentUser?.getIdToken();
        if (!token || sock.readyState !== WebSocket.OPEN) return;
        sock.send(
          JSON.stringify({
            type: "auth",
            token,
            ...(orderNumber ? { orderNumber } : {}),
            ...(channel ? { channel } : {}),
          }),
        );
      } catch {
        /* ignore auth token lookup failures */
      }
    };

    const connect = () => {
      if (closed) return;
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      const wsUrl = `${protocol}//${window.location.host}/ws/payments`;
      const sock = new WebSocket(wsUrl);
      wsRef.current = sock;

      sock.addEventListener("open", () => {
        if (closed) {
          sock.close();
          return;
        }
        attempt = 0;
        setConnected(true);
        void sendAuth(sock);

        if (pingTimer) clearInterval(pingTimer);
        pingTimer = setInterval(() => {
          if (sock.readyState === WebSocket.OPEN) {
            sock.send(JSON.stringify({ type: "ping" }));
          }
        }, 25_000);
      });

      sock.addEventListener("message", (event) => {
        try {
          const msg = JSON.parse(String(event.data)) as ServerWsMessage;
          if (msg.type === "rates:update" && msg.rates) {
            setRates(msg.rates);
          } else if (msg.type === "monitor:status" && Array.isArray(msg.watchers)) {
            setWatchers(msg.watchers);
          } else if (msg.type === "invoice:update" && msg.invoice) {
            setLatestInvoice(msg.invoice);
            void queryClient.invalidateQueries({ queryKey: ["payments", "order", msg.invoice.orderNumber] });
            void queryClient.invalidateQueries({ queryKey: ["admin", "payments"] });
            if (msg.invoice.orderId) {
              void queryClient.invalidateQueries({ queryKey: ["orders", msg.invoice.orderId] });
            }
          }
        } catch {
          /* ignore malformed frames */
        }
      });

      sock.addEventListener("close", () => {
        if (!closed) {
          setConnected(false);
        }
        wsRef.current = null;
        if (pingTimer) {
          clearInterval(pingTimer);
          pingTimer = null;
        }
        if (!closed) {
          const delay = Math.min(20_000, 1500 * 2 ** Math.min(attempt, 4));
          attempt += 1;
          reconnectTimer = setTimeout(connect, delay);
        }
      });

      sock.addEventListener("error", () => {
        try {
          sock.close();
        } catch {
          /* ignore */
        }
      });
    };

    connect();

    return () => {
      closed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (pingTimer) clearInterval(pingTimer);
      if (wsRef.current) {
        try {
          wsRef.current.close();
        } catch {
          /* ignore */
        }
        wsRef.current = null;
      }
    };
  }, [user, orderNumber, channel, queryClient]);

  return {
    connected,
    rates,
    watchers,
    latestInvoice,
  };
}
