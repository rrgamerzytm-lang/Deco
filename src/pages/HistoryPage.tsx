import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Calendar, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { Attribution } from "@/components/Attribution";
import { Page, fieldClass } from "@/components/Page";
import { ProductImage, RarityBadge } from "@/components/ProductCard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CATEGORIES, formatUsd } from "@/lib/catalog";
import { fetchHistoryDatesClient, fetchHistoryDayClient } from "@/lib/catalog.client";
import { formatDate } from "@/lib/format";

export function HistoryPage() {
  const [selectedDate, setSelectedDate] = useState("");
  const [q, setQ] = useState("");
  const [term, setTerm] = useState("");
  const [category, setCategory] = useState("");
  const [page, setPage] = useState(1);

  const datesQuery = useQuery({
    queryKey: ["history", "dates"],
    queryFn: () => fetchHistoryDatesClient(),
  });

  useEffect(() => {
    if (datesQuery.data?.ok && !selectedDate && datesQuery.data.dates.length > 0) {
      setSelectedDate(datesQuery.data.dates[0] ?? "");
    }
  }, [datesQuery.data, selectedDate]);

  const dayQuery = useQuery({
    queryKey: ["history", "day", selectedDate, q, category, page],
    queryFn: () => fetchHistoryDayClient({ date: selectedDate, q, category, page }),
    enabled: Boolean(selectedDate),
  });

  if (datesQuery.isPending) {
    return (
      <Page title="Past Discord shops" intro="Browse historical Discord shop rotations from itemshop.gg.">
        <div className="shimmer h-56 rounded-2xl" />
      </Page>
    );
  }

  if (!datesQuery.data?.ok) {
    const reason = datesQuery.data?.reason;
    return (
      <Page title="Past Discord shops" intro="Browse historical Discord shop rotations from itemshop.gg.">
        <div className="glass rounded-2xl p-8 text-center">
          <Calendar className="mx-auto size-9 text-primary-glow" />
          <h2 className="mt-3 text-lg font-semibold">
            {reason === "missing_key" ? "Historical shop API key not configured" : "Past shops unavailable"}
          </h2>
          <p className="mx-auto mt-2 max-w-md text-sm text-muted-foreground">
            {reason === "missing_key"
              ? "Today's live shop works without a key. Add a server-side ITEMSHOP_API_KEY environment variable to unlock historical shop snapshots."
              : "Historical shop data could not be loaded right now. Try again shortly."}
          </p>
          <Button asChild variant="glow" className="mt-5">
            <Link to="/shop">Browse today's shop</Link>
          </Button>
          <Attribution className="mt-6 justify-center" />
        </div>
      </Page>
    );
  }

  const dates = datesQuery.data.dates;
  const dayData = dayQuery.data;
  const pages = dayData?.ok ? Math.max(1, Math.ceil(dayData.total / dayData.pageSize)) : 1;

  return (
    <Page title="Past Discord shops" intro="Compare historical shop rotations against items currently available today." width="max-w-7xl">
      <Attribution className="mb-6" />

      <div className="glass grid gap-3 rounded-2xl p-4 md:grid-cols-[14rem_12rem_minmax(0,1fr)_auto]">
        <label className="space-y-1 text-xs text-muted-foreground">
          Shop date
          <select
            className={fieldClass}
            value={selectedDate}
            onChange={(e) => {
              setSelectedDate(e.target.value);
              setPage(1);
            }}
          >
            {dates.map((d) => (
              <option key={d} value={d}>
                {formatDate(d)}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1 text-xs text-muted-foreground">
          Category
          <select
            className={fieldClass}
            value={category}
            onChange={(e) => {
              setCategory(e.target.value);
              setPage(1);
            }}
          >
            <option value="">All categories</option>
            {CATEGORIES.map((c) => (
              <option key={c.slug} value={c.slug}>
                {c.label}
              </option>
            ))}
          </select>
        </label>
        <form
          className="contents"
          onSubmit={(e) => {
            e.preventDefault();
            setQ(term);
            setPage(1);
          }}
        >
          <label className="space-y-1 text-xs text-muted-foreground">
            Search
            <Input
              value={term}
              onChange={(e) => setTerm(e.target.value)}
              placeholder="Search items in this rotation"
              className="h-10 bg-background/60"
            />
          </label>
          <Button type="submit" variant="glow" className="self-end">
            <Search /> Filter
          </Button>
        </form>
      </div>

      {dayQuery.isPending ? (
        <div className="mt-6 grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-4">
          {Array.from({ length: 8 }, (_, i) => (
            <div key={i} className="glass shimmer h-72 rounded-2xl" />
          ))}
        </div>
      ) : dayData?.ok ? (
        <>
          <p className="mt-6 text-sm text-muted-foreground">
            {dayData.total.toLocaleString("en-US")} items on {formatDate(dayData.shopDate)}
          </p>
          <div className="mt-4 grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-4">
            {dayData.items.map((item) => (
              <article key={item.id} className="glass flex flex-col overflow-hidden rounded-2xl p-4">
                <div className="relative aspect-square overflow-hidden rounded-xl bg-muted/30">
                  <ProductImage src={item.image} alt={item.name} className="size-full p-4" />
                  <span
                    className={`absolute left-2 top-2 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                      item.inCurrentShop ? "bg-success/20 text-success" : "bg-background/80 text-muted-foreground"
                    }`}
                  >
                    {item.inCurrentShop ? "In shop today" : "Not in current shop"}
                  </span>
                </div>
                <div className="mt-3 flex items-center justify-between gap-2">
                  <span className="truncate text-xs text-muted-foreground">{item.type}</span>
                  <RarityBadge name={item.rarity_name} color={item.rarity_color} />
                </div>
                <h3 className="mt-1 line-clamp-2 font-display font-semibold">{item.name}</h3>
                <div className="mt-auto flex items-center justify-between gap-2 pt-3">
                  <span className="font-display font-bold">
                    {item.price_currency === "USD" && item.price_amount != null
                      ? formatUsd(item.price_amount)
                      : item.price_amount != null
                        ? `${item.price_amount.toLocaleString("en-US")} ${item.price_currency ?? ""}`
                        : item.price_label ?? "—"}
                  </span>
                  {item.inCurrentShop && (
                    <Button asChild size="sm" variant="secondary">
                      <Link to="/product/$productId" params={{ productId: item.id }}>
                        View
                      </Link>
                    </Button>
                  )}
                </div>
              </article>
            ))}
          </div>
          {pages > 1 && (
            <nav className="mt-8 flex items-center justify-center gap-4">
              <Button variant="glass" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                Previous
              </Button>
              <span className="text-sm text-muted-foreground">
                Page {page} of {pages}
              </span>
              <Button variant="glass" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>
                Next
              </Button>
            </nav>
          )}
        </>
      ) : (
        <p className="glass mt-6 rounded-2xl p-8 text-center text-sm text-muted-foreground">
          No historical snapshot available for this date.
        </p>
      )}
    </Page>
  );
}
