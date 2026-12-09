import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Link,
  Outlet,
  type SearchSchemaInput,
  useRouter,
} from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { PageLoader } from "@/components/ProductCard";
import { SiteFooter } from "@/components/SiteFooter";
import { SiteHeader } from "@/components/SiteHeader";
import { Toaster } from "@/components/ui/sonner";
import { AuthProvider, useAuth } from "@/lib/auth";
import { CartProvider } from "@/lib/cart";
import type { ShopFilterInput } from "@/lib/catalog.client";
import { AccountPage } from "@/pages/AccountPage";
import { AdminPage, type AdminTabKey } from "@/pages/AdminPage";
import { AuthPage } from "@/pages/AuthPage";
import { CartPage } from "@/pages/CartPage";
import { CheckoutPage } from "@/pages/CheckoutPage";
import { HistoryPage } from "@/pages/HistoryPage";
import { HomePage } from "@/pages/HomePage";
import { OrderDetailPage } from "@/pages/OrderDetailPage";
import { ProductDetailPage } from "@/pages/ProductDetailPage";
import { ReviewsPage } from "@/pages/ReviewsPage";
import { ShopPage } from "@/pages/ShopPage";
import { SupportPage } from "@/pages/SupportPage";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 60_000,
      retry: 1,
    },
  },
});

function RootComponent() {
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <CartProvider>
          <ErrorBoundary>
            <div className="flex min-h-screen flex-col">
              <SiteHeader />
              <main className="flex-1">
                <Outlet />
              </main>
              <SiteFooter />
            </div>
            <Toaster theme="dark" position="top-center" richColors />
          </ErrorBoundary>
        </CartProvider>
      </AuthProvider>
    </QueryClientProvider>
  );
}

function NotFoundComponent() {
  return (
    <div className="flex min-h-[60vh] items-center justify-center px-4">
      <div className="max-w-md text-center">
        <h1 className="text-7xl font-bold text-foreground">404</h1>
        <h2 className="mt-4 text-xl font-semibold text-foreground">Page not found</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          The page you're looking for doesn't exist or has been moved.
        </p>
        <div className="mt-6">
          <Link
            to="/"
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Go home
          </Link>
        </div>
      </div>
    </div>
  );
}

function AuthenticatedGate() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const redirectedRef = useRef(false);

  useEffect(() => {
    if (loading) return;
    if (user) {
      redirectedRef.current = false;
      return;
    }
    const loc = router.stores.location.get();
    if (loc.pathname.startsWith("/auth") || redirectedRef.current) return;
    redirectedRef.current = true;
    const redirectTarget = safePath(loc.href) ?? "/account";
    void router.navigate({
      to: "/auth",
      search: { redirect: redirectTarget },
      replace: true,
    });
  }, [loading, user, router]);

  if (loading || !user) return <PageLoader />;
  return <Outlet />;
}

const rootRoute = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
});

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: HomePage,
});

const str = (v: unknown) => (typeof v === "string" ? v.slice(0, 80) : "");

const shopRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/shop",
  validateSearch: (search: Partial<Record<keyof ShopFilterInput, unknown>> & SearchSchemaInput): ShopFilterInput => ({
    category: str(search["category"]),
    rarity: str(search["rarity"]),
    price: str(search["price"]),
    availability: str(search["availability"]),
    q: str(search["q"]),
    sort: str(search["sort"]) || "featured",
    page: Math.max(1, Math.min(500, Math.floor(Number(search["page"])) || 1)),
  }),
  component: ShopPage,
});

const productRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/product/$productId",
  component: ProductDetailPage,
});

const cartRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/cart",
  component: CartPage,
});

const historyRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/history",
  component: HistoryPage,
});

const reviewsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/reviews",
  component: ReviewsPage,
});

const supportRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/support",
  component: SupportPage,
});

function safePath(v: unknown): string | null {
  if (typeof v !== "string") return null;
  if (!v.startsWith("/") || v.startsWith("//")) return null;
  if (v === "/auth" || v.startsWith("/auth?") || v.startsWith("/auth/")) return null;
  return v;
}

const authRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/auth",
  validateSearch: (s: Record<string, unknown>): { redirect?: string } => {
    const r = safePath(s["redirect"]);
    return r ? { redirect: r } : {};
  },
  component: AuthPage,
});

const authenticatedRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "/_authenticated",
  component: AuthenticatedGate,
});

const accountRoute = createRoute({
  getParentRoute: () => authenticatedRoute,
  path: "/account",
  component: AccountPage,
});

const checkoutRoute = createRoute({
  getParentRoute: () => authenticatedRoute,
  path: "/checkout",
  component: CheckoutPage,
});

const orderDetailRoute = createRoute({
  getParentRoute: () => authenticatedRoute,
  path: "/orders/$orderId",
  component: OrderDetailPage,
});

const ADMIN_TABS: AdminTabKey[] = ["overview", "orders", "wallet", "payments", "products", "reviews", "support", "customers"];

const adminRoute = createRoute({
  getParentRoute: () => authenticatedRoute,
  path: "/admin",
  validateSearch: (s: Record<string, unknown>): { tab?: AdminTabKey } => {
    const tab = ADMIN_TABS.find((t) => t === s["tab"]);
    return tab && tab !== "overview" ? { tab } : {};
  },
  component: AdminPage,
});

const routeTree = rootRoute.addChildren([
  indexRoute,
  shopRoute,
  productRoute,
  cartRoute,
  historyRoute,
  reviewsRoute,
  supportRoute,
  authRoute,
  authenticatedRoute.addChildren([accountRoute, checkoutRoute, orderDetailRoute, adminRoute]),
]);

export const router = createRouter({
  routeTree,
  context: { queryClient },
  scrollRestoration: true,
  defaultPendingComponent: PageLoader,
  defaultPendingMs: 200,
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
