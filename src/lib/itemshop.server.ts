// Server-only client for the itemshop.gg Item Shop API (https://itemshop.gg/developers).
// Caches today's shop in memory + /tmp file with conditional requests (ETag) and rate-limit backoff.

import fs from 'fs';
import { ATTRIBUTION, categoryForType, rarityRank } from './catalog';
import { getProfileCordPrices, normalizeProductKey } from './profilecord.server';

const API_BASE = 'https://itemshop.gg/api/v1';
const SHOP_ENDPOINT = '/shop/discord';
const USER_AGENT = 'Decors-Marketplace/1.0 (Discord cosmetics storefront)';
const REFRESH_MS = 10 * 60 * 1000;
const CACHE_FILE = '/tmp/decors-itemshop-cache.json';

export type ApiItem = {
  id: string;
  itemKey: string | null;
  name: string;
  type: string | null;
  rarity: { name: string | null; color: string | null } | null;
  price: {
    amount: number | null;
    label: string | null;
    currency: string | null;
    currencyIcon: string | null;
    regular: number | null;
  } | null;
  images: { card: string | null; render: string | null } | null;
  badge: string | null;
  availability: { from: string | null; until: string | null; untilLabel: string | null } | null;
  bundle: unknown;
  contents: unknown[] | null;
  soldOut: boolean | null;
};

export type ApiSection = {
  title: string | null;
  upcoming: boolean | null;
  endsAt: string | null;
  items: ApiItem[];
};

export type ApiShop = {
  game: string;
  shopDate: string | null;
  updatedAt: string | null;
  itemCount: number | null;
  sections: ApiSection[];
};

type ApiMeta = { attribution?: { text?: string; url?: string } };

export type CachedShopProduct = {
  id: string;
  source: 'api';
  name: string;
  type: string;
  category: string;
  rarity_name: string | null;
  rarity_color: string | null;
  rarity_rank: number;
  price_amount: number | null;
  price_label: string | null;
  price_currency: string | null;
  price_regular: number | null;
  usd_price: number | null;
  nitro_price_usd: number | null;
  image_card: string | null;
  image_render: string | null;
  badge: string | null;
  section_title: string | null;
  available_from: string | null;
  available_until: string | null;
  until_label: string | null;
  sold_out: boolean;
  upcoming: boolean;
  contents: string[];
  in_current_shop: boolean;
  position: number;
  first_seen_at: string;
  last_seen_at: string;
  updated_at: string;
};

export type SyncStateSnapshot = {
  etag: string | null;
  lastCheckedAt: string | null;
  lastSuccessAt: string | null;
  nextCheckAt: number;
  shopDate: string | null;
  sourceUpdatedAt: string | null;
  itemCount: number | null;
  lastError: string | null;
  attributionUrl: string;
};

export type SyncLogEntry = {
  endpoint: string;
  outcome: 'updated' | 'not_modified' | 'rate_limited' | 'error';
  httpStatus?: number;
  itemCount?: number;
  message?: string;
  durationMs: number;
  createdAt: string;
};

type ShopCachePayload = {
  items: CachedShopProduct[];
  sync: SyncStateSnapshot;
  lastLog: SyncLogEntry | null;
};

let memCache: ShopCachePayload | null = null;
let inflightSync: Promise<ShopCachePayload> | null = null;

function loadDiskCache(): ShopCachePayload | null {
  try {
    if (!fs.existsSync(CACHE_FILE)) return null;
    const raw = fs.readFileSync(CACHE_FILE, 'utf8');
    return JSON.parse(raw) as ShopCachePayload;
  } catch {
    return null;
  }
}

function saveDiskCache(payload: ShopCachePayload): void {
  try {
    fs.writeFileSync(CACHE_FILE, JSON.stringify(payload), 'utf8');
  } catch {
    // Non-fatal in read-only environments
  }
}

function mapContents(contents: unknown[] | null | undefined): string[] {
  if (!Array.isArray(contents)) return [];
  return contents
    .map((c) => {
      if (typeof c === 'string') return c;
      if (c && typeof c === 'object' && 'name' in c) return String((c as { name: unknown }).name);
      return '';
    })
    .filter(Boolean)
    .slice(0, 50);
}

export async function getLiveShopCatalogue(force = false): Promise<ShopCachePayload> {
  if (!memCache) {
    memCache = loadDiskCache();
  }
  const now = Date.now();
  if (!force && memCache && now < memCache.sync.nextCheckAt && memCache.items.length > 0) {
    return memCache;
  }
  if (inflightSync) return inflightSync;

  inflightSync = (async () => {
    const started = Date.now();
    const startedIso = new Date(started).toISOString();
    const prevSync: SyncStateSnapshot = memCache?.sync ?? {
      etag: null,
      lastCheckedAt: null,
      lastSuccessAt: null,
      nextCheckAt: 0,
      shopDate: null,
      sourceUpdatedAt: null,
      itemCount: null,
      lastError: null,
      attributionUrl: ATTRIBUTION.url,
    };

    const headers: Record<string, string> = {
      Accept: 'application/json',
      'User-Agent': USER_AGENT,
    };
    if (prevSync.etag && memCache?.items.length) {
      headers['If-None-Match'] = prevSync.etag;
    }
    const key = process.env['ITEMSHOP_API_KEY'];
    if (key) headers['Authorization'] = `Bearer ${key}`;

    try {
      const res = await fetch(`${API_BASE}${SHOP_ENDPOINT}`, {
        headers,
        signal: AbortSignal.timeout(20000),
      });

      if (res.status === 304 && memCache) {
        const updated: ShopCachePayload = {
          items: memCache.items,
          sync: {
            ...prevSync,
            lastCheckedAt: startedIso,
            nextCheckAt: started + REFRESH_MS,
            lastError: null,
          },
          lastLog: {
            endpoint: SHOP_ENDPOINT,
            outcome: 'not_modified',
            httpStatus: 304,
            itemCount: memCache.items.length,
            message: 'Shop unchanged since last check',
            durationMs: Date.now() - started,
            createdAt: startedIso,
          },
        };
        memCache = updated;
        saveDiskCache(updated);
        return updated;
      }

      if (res.status === 429) {
        const retry = Math.max(60, Number(res.headers.get('retry-after')) || 60);
        const updated: ShopCachePayload = {
          items: memCache?.items ?? [],
          sync: {
            ...prevSync,
            lastCheckedAt: startedIso,
            nextCheckAt: started + retry * 1000,
            lastError: 'Rate limited by itemshop.gg',
          },
          lastLog: {
            endpoint: SHOP_ENDPOINT,
            outcome: 'rate_limited',
            httpStatus: 429,
            message: `Retry after ${retry}s`,
            durationMs: Date.now() - started,
            createdAt: startedIso,
          },
        };
        memCache = updated;
        saveDiskCache(updated);
        return updated;
      }

      if (!res.ok) {
        const message = `itemshop.gg answered ${res.status}`;
        const updated: ShopCachePayload = {
          items: memCache?.items ?? [],
          sync: {
            ...prevSync,
            lastCheckedAt: startedIso,
            nextCheckAt: started + 60_000,
            lastError: message,
          },
          lastLog: {
            endpoint: SHOP_ENDPOINT,
            outcome: 'error',
            httpStatus: res.status,
            message,
            durationMs: Date.now() - started,
            createdAt: startedIso,
          },
        };
        memCache = updated;
        saveDiskCache(updated);
        return updated;
      }

      const body = (await res.json()) as { data: ApiShop; meta?: ApiMeta };
      const profileCordPrices = await getProfileCordPrices().catch(() => new Map());
      const prevFirstSeen = new Map((memCache?.items ?? []).map((p) => [p.id, p.first_seen_at]));

      const out = new Map<string, CachedShopProduct>();
      let position = 0;
      for (const section of body.data?.sections ?? []) {
        for (const item of section.items ?? []) {
          if (!item?.id || !item.name) continue;
          const id = String(item.id);
          if (out.has(id)) continue;

          const directUsd =
            item.price?.currency === 'USD' && item.price?.amount != null
              ? Number(item.price.amount)
              : null;
          const pc = profileCordPrices.get(normalizeProductKey(item.name));
          const usdPrice = pc?.nitroPrice ?? directUsd ?? (pc ? pc.standardPrice : null);
          const nitroPriceUsd = pc?.nitroPrice ?? null;

          out.set(id, {
            id,
            source: 'api',
            name: item.name,
            type: item.type ?? 'Unknown',
            category: categoryForType(item.type),
            rarity_name: item.rarity?.name ?? null,
            rarity_color: item.rarity?.color ?? null,
            rarity_rank: rarityRank(item.rarity?.name),
            price_amount: item.price?.amount ?? null,
            price_label: item.price?.label ?? null,
            price_currency: item.price?.currency ?? null,
            price_regular: item.price?.regular ?? null,
            usd_price: usdPrice,
            nitro_price_usd: nitroPriceUsd,
            image_card: item.images?.card ?? null,
            image_render: item.images?.render ?? null,
            badge: item.badge ?? null,
            section_title: section.title ?? null,
            available_from: item.availability?.from ?? null,
            available_until: item.availability?.until ?? section.endsAt ?? null,
            until_label: item.availability?.untilLabel ?? null,
            sold_out: Boolean(item.soldOut),
            upcoming: Boolean(section.upcoming),
            contents: mapContents(item.contents),
            in_current_shop: true,
            position: position++,
            first_seen_at: prevFirstSeen.get(id) ?? startedIso,
            last_seen_at: startedIso,
            updated_at: startedIso,
          });
        }
      }

      const items = [...out.values()];
      const updated: ShopCachePayload = {
        items,
        sync: {
          etag: res.headers.get('etag'),
          lastCheckedAt: startedIso,
          lastSuccessAt: startedIso,
          nextCheckAt: started + REFRESH_MS,
          shopDate: body.data?.shopDate ?? null,
          sourceUpdatedAt: body.data?.updatedAt ?? null,
          itemCount: items.length,
          lastError: null,
          attributionUrl: body.meta?.attribution?.url ?? ATTRIBUTION.url,
        },
        lastLog: {
          endpoint: SHOP_ENDPOINT,
          outcome: 'updated',
          httpStatus: 200,
          itemCount: items.length,
          message: `Synced ${items.length} items from itemshop.gg`,
          durationMs: Date.now() - started,
          createdAt: startedIso,
        },
      };
      memCache = updated;
      saveDiskCache(updated);
      return updated;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Network error';
      const updated: ShopCachePayload = {
        items: memCache?.items ?? [],
        sync: {
          ...prevSync,
          lastCheckedAt: startedIso,
          nextCheckAt: started + 60_000,
          lastError: message,
        },
        lastLog: {
          endpoint: SHOP_ENDPOINT,
          outcome: 'error',
          message,
          durationMs: Date.now() - started,
          createdAt: startedIso,
        },
      };
      memCache = updated;
      saveDiskCache(updated);
      return updated;
    }
  })();

  try {
    return await inflightSync;
  } finally {
    inflightSync = null;
  }
}

// ---------- Historical shop (needs ITEMSHOP_API_KEY, server-side only) ----------
export type HistoryItem = {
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
};

export type HistoryResult<T> =
  | { ok: true; data: T; attributionUrl: string }
  | { ok: false; reason: 'missing_key' | 'invalid_key' | 'not_recorded' | 'rate_limited' | 'unavailable' };

const HISTORY_TTL_MS = 30 * 60 * 1000;
let datesCache: { at: number; dates: string[] } | null = null;
const dayCache = new Map<string, { at: number; shopDate: string; exact: boolean; items: HistoryItem[] }>();

async function keyedGet(
  path: string,
): Promise<{ ok: true; body: unknown } | { ok: false; reason: Exclude<HistoryResult<never>, { ok: true }>['reason'] }> {
  const key = process.env['ITEMSHOP_API_KEY'];
  if (!key) return { ok: false, reason: 'missing_key' };
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT, Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    return { ok: false, reason: 'unavailable' };
  }
  if (res.status === 401) return { ok: false, reason: 'invalid_key' };
  if (res.status === 404) return { ok: false, reason: 'not_recorded' };
  if (res.status === 429) return { ok: false, reason: 'rate_limited' };
  if (!res.ok) return { ok: false, reason: 'unavailable' };
  return { ok: true, body: await res.json() };
}

export async function fetchHistoryDates(): Promise<HistoryResult<string[]>> {
  if (datesCache && Date.now() - datesCache.at < HISTORY_TTL_MS) {
    return { ok: true, data: datesCache.dates, attributionUrl: ATTRIBUTION.url };
  }
  const res = await keyedGet('/history/discord');
  if (!res.ok) {
    if (datesCache && res.reason !== 'missing_key' && res.reason !== 'invalid_key') {
      return { ok: true, data: datesCache.dates, attributionUrl: ATTRIBUTION.url };
    }
    return res;
  }
  const dates = ((res.body as { data?: unknown }).data ?? []) as string[];
  datesCache = { at: Date.now(), dates: dates.filter((d) => typeof d === 'string') };
  return { ok: true, data: datesCache.dates, attributionUrl: ATTRIBUTION.url };
}

export async function fetchHistoryDay(
  date: string,
): Promise<HistoryResult<{ shopDate: string; exact: boolean; items: HistoryItem[] }>> {
  const cached = dayCache.get(date);
  if (cached) return { ok: true, data: cached, attributionUrl: ATTRIBUTION.url };
  const res = await keyedGet(`/history/discord/${date}`);
  if (!res.ok) return res;
  const data = (res.body as { data?: { shopDate?: string; exact?: boolean; shop?: ApiShop } }).data;
  const items: HistoryItem[] = [];
  for (const section of data?.shop?.sections ?? []) {
    for (const item of section.items ?? []) {
      if (!item?.id || !item.name) continue;
      items.push({
        id: String(item.id),
        name: item.name,
        type: item.type ?? 'Unknown',
        category: categoryForType(item.type),
        rarity_name: item.rarity?.name ?? null,
        rarity_color: item.rarity?.color ?? null,
        price_amount: item.price?.amount ?? null,
        price_label: item.price?.label ?? null,
        price_currency: item.price?.currency ?? null,
        image: item.images?.card ?? item.images?.render ?? null,
        section: section.title ?? null,
      });
    }
  }
  const entry = { at: Date.now(), shopDate: data?.shopDate ?? date, exact: data?.exact ?? true, items };
  if (dayCache.size >= 2) {
    const oldest = [...dayCache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
    if (oldest) dayCache.delete(oldest[0]);
  }
  dayCache.set(date, entry);
  return { ok: true, data: entry, attributionUrl: ATTRIBUTION.url };
}
