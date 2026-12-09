import { ATTRIBUTION, CATEGORIES, type ProductSummary, rarityRank } from './catalog';
import {
  getApprovedReviews,
  getSyncStateDoc,
  listVisibleFirestoreProducts,
  type ReviewRecord,
} from './firestore.service';

export type SyncInfo = {
  lastSuccessAt: string | null;
  lastCheckedAt: string | null;
  sourceUpdatedAt: string | null;
  shopDate: string | null;
  itemCount: number | null;
  stale: boolean;
  attributionUrl: string;
};

type LiveCatalogResponse = {
  ok: boolean;
  items: ProductSummary[];
  sync: SyncInfo & { lastError?: string | null };
  historyKeyConfigured?: boolean;
};

const PAGE_SIZE = 24;

export async function fetchMergedCatalogue(): Promise<{
  items: ProductSummary[];
  sync: SyncInfo;
  historyKeyConfigured: boolean;
}> {
  const [liveRes, fsProducts, fsSync] = await Promise.all([
    fetch('/api/catalog/live')
      .then((r) => (r.ok ? (r.json() as Promise<LiveCatalogResponse>) : null))
      .catch(() => null),
    listVisibleFirestoreProducts().catch(() => []),
    getSyncStateDoc().catch(() => null),
  ]);

  const byId = new Map<string, ProductSummary>();

  if (liveRes?.items) {
    for (const item of liveRes.items) {
      byId.set(item.id, item);
    }
  }

  for (const fp of fsProducts) {
    const existing = byId.get(fp.id);
    if (existing) {
      // Firestore holds store-side overrides (price override, hidden=false, stock, description)
      byId.set(fp.id, {
        ...existing,
        override_price_usd: fp.override_price_usd ?? null,
        usd_price: fp.override_price_usd ?? existing.usd_price ?? fp.usd_price,
        stock: fp.stock ?? existing.stock,
        description: fp.description ?? existing.description ?? null,
      });
    } else {
      byId.set(fp.id, fp);
    }
  }

  const sync: SyncInfo = {
    lastSuccessAt: liveRes?.sync?.lastSuccessAt ?? fsSync?.lastSuccessAt ?? null,
    lastCheckedAt: liveRes?.sync?.lastCheckedAt ?? fsSync?.lastCheckedAt ?? null,
    sourceUpdatedAt: liveRes?.sync?.sourceUpdatedAt ?? fsSync?.sourceUpdatedAt ?? null,
    shopDate: liveRes?.sync?.shopDate ?? fsSync?.shopDate ?? null,
    itemCount: liveRes?.sync?.itemCount ?? fsSync?.itemCount ?? byId.size,
    stale: Boolean(liveRes?.sync?.lastError || fsSync?.lastError),
    attributionUrl: liveRes?.sync?.attributionUrl ?? fsSync?.attributionUrl ?? ATTRIBUTION.url,
  };

  return {
    items: [...byId.values()],
    sync,
    historyKeyConfigured: Boolean(liveRes?.historyKeyConfigured),
  };
}

export async function getHomeData(): Promise<{
  featured: ProductSummary[];
  recent: ProductSummary[];
  rare: ProductSummary[];
  reviews: ReviewRecord[];
  sync: SyncInfo;
}> {
  const [{ items, sync }, reviews] = await Promise.all([fetchMergedCatalogue(), getApprovedReviews(6)]);

  const withImage = items.filter((p) => p.in_current_shop && !p.hidden && Boolean(p.image_card));
  const featured = [...withImage]
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
    .slice(0, 8);
  const recent = [...withImage]
    .sort((a, b) => (b.first_seen_at ?? '').localeCompare(a.first_seen_at ?? '') || b.id.localeCompare(a.id))
    .slice(0, 8);
  const rare = [...withImage]
    .sort(
      (a, b) =>
        (b.rarity_rank ?? rarityRank(b.rarity_name)) - (a.rarity_rank ?? rarityRank(a.rarity_name)) ||
        (b.usd_price ?? 0) - (a.usd_price ?? 0),
    )
    .slice(0, 8);

  return { featured, recent, rare, reviews, sync };
}

export type ShopFilterInput = {
  category: string;
  rarity: string;
  price: string;
  availability: string;
  q: string;
  sort: string;
  page: number;
};

export async function listShopProducts(input: ShopFilterInput) {
  const { items, sync } = await fetchMergedCatalogue();

  const rarityMap = new Map<string, { name: string; color: string | null; rank: number }>();
  for (const p of items) {
    if (p.rarity_name && !rarityMap.has(p.rarity_name)) {
      rarityMap.set(p.rarity_name, {
        name: p.rarity_name,
        color: p.rarity_color,
        rank: p.rarity_rank ?? rarityRank(p.rarity_name),
      });
    }
  }
  const rarities = [...rarityMap.values()]
    .sort((a, b) => b.rank - a.rank || a.name.localeCompare(b.name))
    .map(({ name, color }) => ({ name, color }));

  let filtered = items.filter((p) => !p.hidden);
  if (CATEGORIES.some((c) => c.slug === input.category)) {
    filtered = filtered.filter((p) => p.category === input.category);
  }
  if (input.rarity) {
    filtered = filtered.filter((p) => p.rarity_name === input.rarity);
  }
  if (input.price === 'under5') {
    filtered = filtered.filter((p) => p.usd_price != null && p.usd_price < 5);
  } else if (input.price === '5to10') {
    filtered = filtered.filter((p) => p.usd_price != null && p.usd_price >= 5 && p.usd_price <= 10);
  } else if (input.price === 'over10') {
    filtered = filtered.filter((p) => p.usd_price != null && p.usd_price > 10);
  } else if (input.price === 'orbs') {
    filtered = filtered.filter((p) => p.price_currency === 'Orbs');
  }

  if (input.availability === 'available') {
    filtered = filtered.filter(
      (p) => !p.sold_out && !p.upcoming && p.in_current_shop && (p.stock == null || p.stock > 0),
    );
  } else if (input.availability === 'unavailable') {
    filtered = filtered.filter((p) => p.sold_out || p.upcoming || !p.in_current_shop || p.stock === 0);
  }

  const q = input.q.trim().toLowerCase();
  if (q) {
    filtered = filtered.filter(
      (p) => p.name.toLowerCase().includes(q) || (p.section_title ?? '').toLowerCase().includes(q),
    );
  }

  filtered.sort((a, b) => {
    switch (input.sort) {
      case 'price-asc':
        return (a.usd_price ?? Number.POSITIVE_INFINITY) - (b.usd_price ?? Number.POSITIVE_INFINITY) || a.name.localeCompare(b.name);
      case 'price-desc':
        return (b.usd_price ?? -1) - (a.usd_price ?? -1) || a.name.localeCompare(b.name);
      case 'newest':
        return (b.first_seen_at ?? '').localeCompare(a.first_seen_at ?? '') || b.id.localeCompare(a.id);
      case 'name':
        return a.name.localeCompare(b.name);
      case 'rarity':
        return (
          (b.rarity_rank ?? rarityRank(b.rarity_name)) - (a.rarity_rank ?? rarityRank(a.rarity_name)) ||
          (a.position ?? 0) - (b.position ?? 0)
        );
      default:
        return (
          Number(b.in_current_shop) - Number(a.in_current_shop) ||
          (a.position ?? 0) - (b.position ?? 0) ||
          a.id.localeCompare(b.id)
        );
    }
  });

  const total = filtered.length;
  const from = (input.page - 1) * PAGE_SIZE;
  const pageItems = filtered.slice(from, from + PAGE_SIZE);

  return {
    items: pageItems,
    total,
    page: input.page,
    pageSize: PAGE_SIZE,
    rarities,
    sync,
    error: items.length === 0 && sync.stale,
  };
}

export async function getProductDetail(id: string): Promise<{
  product: (ProductSummary & { contents: string[] }) | null;
  related: ProductSummary[];
  sync: SyncInfo;
}> {
  const { items, sync } = await fetchMergedCatalogue();
  const product = items.find((p) => p.id === id && !p.hidden) ?? null;
  if (!product) return { product: null, related: [], sync };

  const related = items
    .filter((p) => {
      if (p.hidden || p.id === product.id) return false;
      return product.section_title ? p.section_title === product.section_title : p.category === product.category;
    })
    .slice(0, 8);

  return {
    product: { ...product, contents: product.contents ?? [] },
    related,
    sync,
  };
}

export type HistoryItemClient = {
  id: string;
  name: string;
  type: string;
  category: string;
  rarity_name: string | null;
  rarity_color: string | null;
  price_amount: number | null;
  price_label: string | null;
  price_currency: string | null;
  image: string | null;
  section: string | null;
  inCurrentShop?: boolean;
};

export async function fetchHistoryDatesClient(): Promise<
  { ok: true; dates: string[]; attributionUrl: string } | { ok: false; reason: string }
> {
  const res = await fetch('/api/history/dates');
  if (!res.ok) return { ok: false, reason: 'unavailable' };
  const data = (await res.json()) as
    | { ok: true; data: string[]; attributionUrl: string }
    | { ok: false; reason: string };
  if (!data.ok) return data;
  return { ok: true, dates: data.data, attributionUrl: data.attributionUrl };
}

export async function fetchHistoryDayClient(params: {
  date: string;
  q: string;
  category: string;
  page: number;
}) {
  const res = await fetch(`/api/history/day/${encodeURIComponent(params.date)}`);
  if (!res.ok) return { ok: false as const, reason: 'unavailable' };
  const body = (await res.json()) as
    | { ok: true; data: { shopDate: string; exact: boolean; items: HistoryItemClient[] }; attributionUrl: string }
    | { ok: false; reason: string };
  if (!body.ok) return body;

  const { items: live } = await fetchMergedCatalogue();
  const liveIds = new Set(live.filter((p) => p.in_current_shop && !p.hidden).map((p) => p.id));

  const q = params.q.trim().toLowerCase();
  const filtered = body.data.items.filter(
    (i) => (!params.category || i.category === params.category) && (!q || i.name.toLowerCase().includes(q)),
  );
  const pageSize = 36;
  const pageItems = filtered.slice((params.page - 1) * pageSize, params.page * pageSize);

  return {
    ok: true as const,
    shopDate: body.data.shopDate,
    exact: body.data.exact,
    total: filtered.length,
    pageSize,
    items: pageItems.map((i) => ({ ...i, inCurrentShop: liveIds.has(i.id) })),
    attributionUrl: body.attributionUrl,
  };
}
