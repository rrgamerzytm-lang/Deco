import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useSearch } from "@tanstack/react-router";
import { RefreshCw, ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import { CustomersPanel, ReviewsPanel, TicketsPanel } from "@/components/admin/MorePanels";
import { OrdersPanel } from "@/components/admin/OrdersPanel";
import { PaymentsPanel } from "@/components/admin/PaymentsPanel";
import { ProductsPanel } from "@/components/admin/ProductsPanel";
import { WalletPanel } from "@/components/admin/WalletPanel";
import { Pill, StatusBadge } from "@/components/admin/ui";
import { Attribution } from "@/components/Attribution";
import { PageLoader } from "@/components/ProductCard";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/lib/auth";
import { formatUsd, type ProductSummary } from "@/lib/catalog";
import { fetchMergedCatalogue } from "@/lib/catalog.client";
import {
  getAuthHeaders,
  listAllFirestoreProductsAdmin,
  listCustomersAdmin,
  listOrdersAdmin,
  listSyncLogsAdmin,
  syncCatalogueToFirestoreAdmin,
} from "@/lib/firestore.service";
import { formatDate, formatDateTime } from "@/lib/format";

const TABS = [
  { key: "overview", label: "Overview" },
  { key: "orders", label: "Orders" },
  { key: "wallet", label: "Wallet & Withdraw" },
  { key: "payments", label: "Payments" },
  { key: "products", label: "Products" },
  { key: "reviews", label: "Reviews" },
  { key: "support", label: "Support" },
  { key: "customers", label: "Customers" },
] as const;

export type AdminTabKey = (typeof TABS)[number]["key"];

export function AdminPage() {
  const { user, loading, isAdmin } = useAuth();
  const search = useSearch({ from: "/_authenticated/admin" }) as { tab?: AdminTabKey };
  const tab = search.tab ?? "overview";

  if (loading) return <PageLoader />;

  if (!isAdmin) {
    return (
      <div className="page-enter mx-auto max-w-md px-4 py-20 text-center">
        <ShieldAlert className="mx-auto size-10 text-warning" />
        <h1 className="mt-4 text-2xl font-bold">No admin access</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {user?.email ? `You're signed in as ${user.email}, which` : "This account"} isn't authorized as an administrator
          {user && !user.emailVerified ? " (or your email address is not yet verified)" : ""}.
        </p>
        <Button asChild variant="glow" className="mt-6">
          <Link to="/">Back to the shop</Link>
        </Button>
      </div>
    );
  }

  return (
    <div className="page-enter mx-auto max-w-7xl px-4 py-10 sm:px-6">
      <h1 className="text-3xl font-bold sm:text-4xl">Admin</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        Manage orders, multi-cryptocurrency payment verification, catalogue sync, and customer support.
      </p>

      <nav className="mt-6 flex gap-1 overflow-x-auto border-b border-border pb-px" aria-label="Admin sections">
        {TABS.map((t) => (
          <Link
            key={t.key}
            to="/admin"
            search={t.key === "overview" ? {} : { tab: t.key }}
            aria-current={tab === t.key ? "page" : undefined}
            className={`shrink-0 rounded-t-lg border-b-2 px-4 py-2.5 text-sm font-medium transition-colors ${
              tab === t.key
                ? "border-primary text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground"
            }`}
          >
            {t.label}
          </Link>
        ))}
      </nav>

      <div className="mt-6">
        {tab === "overview" && <Overview />}
        {tab === "orders" && <OrdersPanel />}
        {tab === "wallet" && <WalletPanel />}
        {tab === "payments" && <PaymentsPanel />}
        {tab === "products" && <ProductsPanel />}
        {tab === "reviews" && <ReviewsPanel />}
        {tab === "support" && <TicketsPanel />}
        {tab === "customers" && <CustomersPanel />}
      </div>
    </div>
  );
}

function Overview() {
  const queryClient = useQueryClient();

  const overviewQuery = useQuery({
    queryKey: ["admin", "overview"],
    queryFn: async () => {
      const [orders, customers, fsProducts, merged, syncLogs, healthRes] = await Promise.all([
        listOrdersAdmin(),
        listCustomersAdmin(),
        listAllFirestoreProductsAdmin().catch(() => []),
        fetchMergedCatalogue(),
        listSyncLogsAdmin(),
        fetch("/api/health")
          .then((r) => (r.ok ? (r.json() as Promise<{ historyKeyConfigured?: boolean }>) : {}))
          .catch(() => ({})),
      ]);

      const completed = orders.filter((o) => o.status === "completed").length;
      const failed = orders.filter((o) => o.status === "failed_refunded").length;
      const pending = orders.filter((o) => o.status !== "completed" && o.status !== "failed_refunded").length;
      const revenue =
        Math.round(
          orders
            .filter((o) => o.status !== "failed_refunded" && o.status !== "order_received")
            .reduce((sum, o) => sum + o.totalUsd, 0) * 100,
        ) / 100;

      const apiProductsCount = merged.items.filter((p) => p.source === "api").length;
      const manualProductsCount = fsProducts.filter((p) => p.source === "manual").length;

      // Build 14-day revenue histogram
      const dayMap = new Map<string, { day: string; revenue: number; orders: number }>();
      for (let i = 13; i >= 0; i--) {
        const d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
        dayMap.set(d, { day: d, revenue: 0, orders: 0 });
      }
      for (const o of orders) {
        const key = o.createdAt.slice(0, 10);
        const bucket = dayMap.get(key);
        if (bucket) {
          bucket.orders += 1;
          if (o.status !== "failed_refunded" && o.status !== "order_received") {
            bucket.revenue = Math.round((bucket.revenue + o.totalUsd) * 100) / 100;
          }
        }
      }

      return {
        totals: {
          revenue,
          orders: orders.length,
          pending,
          completed,
          failed,
          customers: customers.length,
          apiProducts: apiProductsCount,
          manualProducts: manualProductsCount,
        },
        days: [...dayMap.values()],
        recent: orders.slice(0, 8),
        sync: merged.sync,
        syncLog: syncLogs,
        historyKeyConfigured: Boolean((healthRes as { historyKeyConfigured?: boolean }).historyKeyConfigured),
      };
    },
  });

  const refresh = useMutation({
    mutationFn: async () => {
      const headers = await getAuthHeaders();
      const res = await fetch("/api/catalog/live?force=1", { headers });
      if (!res.ok) throw new Error("Forced sync failed.");
      const data = (await res.json()) as {
        items: ProductSummary[];
        sync: {
          etag: string | null;
          lastCheckedAt: string | null;
          lastSuccessAt: string | null;
          shopDate: string | null;
          sourceUpdatedAt: string | null;
          itemCount: number | null;
          lastError: string | null;
          attributionUrl: string;
        };
        lastLog: {
          endpoint: string;
          outcome: "updated" | "not_modified" | "rate_limited" | "error";
          httpStatus?: number;
          itemCount?: number;
          message?: string;
          durationMs: number;
        } | null;
      };
      await syncCatalogueToFirestoreAdmin(data.items, data.sync, data.lastLog);
    },
    onSuccess: async () => {
      toast.success("Catalogue synced to Firestore.");
      await queryClient.invalidateQueries({ queryKey: ["admin"] });
      await queryClient.invalidateQueries({ queryKey: ["products"] });
      await queryClient.invalidateQueries({ queryKey: ["home"] });
    },
    onError: () => toast.error("The catalogue couldn't be refreshed."),
  });

  if (overviewQuery.isPending) return <div className="shimmer h-64 rounded-2xl" />;
  if (overviewQuery.isError || !overviewQuery.data) {
    return (
      <div className="glass rounded-2xl p-8 text-center text-sm text-destructive">
        Could not load overview metrics.
      </div>
    );
  }

  const data = overviewQuery.data;
  const t = data.totals;
  const stats = [
    { label: "Revenue", value: formatUsd(t.revenue) },
    { label: "Orders", value: String(t.orders) },
    { label: "In progress", value: String(t.pending) },
    { label: "Completed", value: String(t.completed) },
    { label: "Failed / refunded", value: String(t.failed) },
    { label: "Customers", value: String(t.customers) },
    { label: "Live products", value: String(t.apiProducts) },
    { label: "Your products", value: String(t.manualProducts) },
  ];
  const peak = Math.max(1, ...data.days.map((d) => d.revenue));

  return (
    <div className="space-y-6">
      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {stats.map((s) => (
          <div key={s.label} className="glass rounded-2xl p-4">
            <dt className="text-xs text-muted-foreground">{s.label}</dt>
            <dd className="mt-1 truncate text-2xl font-bold">{s.value}</dd>
          </div>
        ))}
      </dl>

      <div className="grid gap-6 lg:grid-cols-2">
        <section className="glass rounded-2xl p-5">
          <h2 className="font-semibold">Revenue, last 14 days</h2>
          <div className="mt-4 flex h-40 items-end gap-1.5" role="img" aria-label="Daily revenue for the last 14 days">
            {data.days.map((d) => (
              <div
                key={d.day}
                className="flex h-full flex-1 items-end"
                title={`${formatDate(d.day)}: ${formatUsd(d.revenue)}, ${d.orders} orders`}
              >
                <div
                  className="w-full rounded-t bg-gradient-primary"
                  style={{ height: `${Math.max(3, (d.revenue / peak) * 100)}%`, opacity: d.revenue > 0 ? 1 : 0.25 }}
                />
              </div>
            ))}
          </div>
          <div className="mt-2 flex justify-between text-xs text-muted-foreground">
            <span>{formatDate(data.days[0]?.day)}</span>
            <span>{formatDate(data.days.at(-1)?.day)}</span>
          </div>
        </section>

        <section className="glass rounded-2xl p-5">
          <div className="flex items-center justify-between gap-3">
            <h2 className="font-semibold">Recent orders</h2>
            <Link
              to="/admin"
              search={{ tab: "orders" }}
              className="text-sm font-medium text-primary-glow underline-offset-4 hover:underline"
            >
              View all
            </Link>
          </div>
          {data.recent.length === 0 ? (
            <p className="mt-4 text-sm text-muted-foreground">No orders yet.</p>
          ) : (
            <ul className="mt-3 divide-y divide-border">
              {data.recent.map((o) => (
                <li key={o.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 py-2.5 text-sm">
                  <span className="min-w-0">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{o.orderNumber}</span>
                      <StatusBadge status={o.status} />
                      {o.isTest && <Pill tone="warn">Test</Pill>}
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">{o.email}</span>
                  </span>
                  <span className="font-semibold">{formatUsd(o.totalUsd)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <section className="glass rounded-2xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-semibold">Live catalogue & Firestore sync</h2>
            <Attribution sync={data.sync} className="mt-1" />
          </div>
          <Button variant="outline" disabled={refresh.isPending} onClick={() => refresh.mutate()}>
            <RefreshCw className={refresh.isPending ? "animate-spin" : ""} />
            {refresh.isPending ? "Syncing…" : "Sync to Firestore"}
          </Button>
        </div>
        <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-4">
          <div>
            <dt className="text-xs text-muted-foreground">Last updated</dt>
            <dd>{formatDateTime(data.sync.lastSuccessAt)}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Last checked</dt>
            <dd>{formatDateTime(data.sync.lastCheckedAt)}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Items in shop</dt>
            <dd>{data.sync.itemCount ?? "—"}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Past shops</dt>
            <dd>{data.historyKeyConfigured ? "Connected" : "Needs an ITEMSHOP_API_KEY"}</dd>
          </div>
        </dl>
        {data.sync.stale && <p className="mt-3 text-sm text-warning">Live API reported a warning — using cached snapshot.</p>}
        {data.syncLog.length > 0 && (
          <ul className="mt-4 divide-y divide-border text-sm">
            {data.syncLog.map((l) => (
              <li key={l.id} className="grid grid-cols-[minmax(0,1fr)_auto] gap-3 py-2">
                <span className="min-w-0 truncate text-muted-foreground">
                  <span className="font-medium capitalize text-foreground">{l.outcome.replace(/_/g, " ")}</span>
                  {l.itemCount != null && ` · ${l.itemCount} items`}
                  {l.message && ` · ${l.message}`}
                </span>
                <span className="text-xs text-muted-foreground">{formatDateTime(l.createdAt)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
