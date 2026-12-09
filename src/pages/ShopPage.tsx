import { queryOptions, useQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { Search } from "lucide-react";
import { useEffect, useState } from "react";
import { Attribution } from "@/components/Attribution";
import { ProductCard, ProductGridSkeleton } from "@/components/ProductCard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CATEGORIES } from "@/lib/catalog";
import { listShopProducts, type ShopFilterInput } from "@/lib/catalog.client";

export const shopQueryOptions = (s: ShopFilterInput) =>
  queryOptions({
    queryKey: ["products", s],
    queryFn: () => listShopProducts(s),
  });

const selectClass = "h-10 w-full rounded-lg border border-input bg-card px-3 text-sm text-foreground";

export function ShopPage() {
  const search = useSearch({ from: "/shop" }) as ShopFilterInput;
  const navigate = useNavigate({ from: "/shop" });
  const { data, isPending } = useQuery(shopQueryOptions(search));
  const [term, setTerm] = useState(search.q);

  useEffect(() => {
    setTerm(search.q);
  }, [search.q]);

  const set = (patch: Partial<ShopFilterInput>) =>
    void navigate({
      search: (prev) => ({ ...prev, page: 1, ...patch }),
    });

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <div className="page-enter mx-auto max-w-7xl px-4 py-10 sm:px-6">
      <h1 className="text-3xl font-bold sm:text-4xl">Shop</h1>
      <Attribution sync={data?.sync} className="mt-3" />

      <form
        className="mt-6 grid grid-cols-[minmax(0,1fr)_auto] gap-2"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          set({ q: term.trim() });
        }}
      >
        <Input
          value={term}
          onChange={(e) => setTerm(e.target.value)}
          placeholder="Search product names or collections"
          aria-label="Search product names"
          className="h-10 bg-card"
        />
        <Button type="submit" variant="glow">
          <Search /> Search
        </Button>
      </form>

      <div className="glass mt-4 grid grid-cols-2 gap-3 rounded-2xl p-4 lg:grid-cols-5">
        <label className="space-y-1 text-xs text-muted-foreground">
          Category
          <select className={selectClass} value={search.category} onChange={(e) => set({ category: e.target.value })}>
            <option value="">All categories</option>
            {CATEGORIES.map((c) => (
              <option key={c.slug} value={c.slug}>
                {c.label}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1 text-xs text-muted-foreground">
          Rarity
          <select className={selectClass} value={search.rarity} onChange={(e) => set({ rarity: e.target.value })}>
            <option value="">All rarities</option>
            {(data?.rarities ?? []).map((r) => (
              <option key={r.name} value={r.name}>
                {r.name}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1 text-xs text-muted-foreground">
          Price
          <select className={selectClass} value={search.price} onChange={(e) => set({ price: e.target.value })}>
            <option value="">Any price</option>
            <option value="under5">Under $5</option>
            <option value="5to10">$5 – $10</option>
            <option value="over10">Over $10</option>
            <option value="orbs">Orbs items</option>
          </select>
        </label>
        <label className="space-y-1 text-xs text-muted-foreground">
          Availability
          <select
            className={selectClass}
            value={search.availability}
            onChange={(e) => set({ availability: e.target.value })}
          >
            <option value="">Any</option>
            <option value="available">Available</option>
            <option value="unavailable">Unavailable</option>
          </select>
        </label>
        <label className="col-span-2 space-y-1 text-xs text-muted-foreground lg:col-span-1">
          Sort by
          <select className={selectClass} value={search.sort} onChange={(e) => set({ sort: e.target.value })}>
            <option value="featured">Featured</option>
            <option value="price-asc">Lowest price</option>
            <option value="price-desc">Highest price</option>
            <option value="newest">Newest</option>
            <option value="name">Alphabetical</option>
            <option value="rarity">Rarity</option>
          </select>
        </label>
      </div>

      {isPending ? (
        <div className="mt-6">
          <ProductGridSkeleton count={12} />
        </div>
      ) : (
        <>
          <p className="mt-6 text-sm text-muted-foreground" aria-live="polite">
            {(data?.total ?? 0).toLocaleString("en-US")} product{data?.total === 1 ? "" : "s"}
          </p>
          {!data || data.items.length === 0 ? (
            <p className="glass mt-4 rounded-2xl p-10 text-center text-muted-foreground">
              {data?.error
                ? "The catalogue is temporarily unavailable. Please try again shortly."
                : "No products match these filters."}
            </p>
          ) : (
            <div className="mt-4 grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-4">
              {data.items.map((p) => (
                <ProductCard key={p.id} product={p} />
              ))}
            </div>
          )}
          {pages > 1 && (
            <nav className="mt-8 flex items-center justify-center gap-4" aria-label="Pagination">
              <Button
                variant="glass"
                disabled={search.page <= 1}
                onClick={() => void navigate({ search: (prev) => ({ ...prev, page: search.page - 1 }) })}
              >
                Previous
              </Button>
              <span className="text-sm text-muted-foreground">
                Page {search.page} of {pages}
              </span>
              <Button
                variant="glass"
                disabled={search.page >= pages}
                onClick={() => void navigate({ search: (prev) => ({ ...prev, page: search.page + 1 }) })}
              >
                Next
              </Button>
            </nav>
          )}
        </>
      )}
    </div>
  );
}
