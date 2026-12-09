// Server-only extractor for Discord cosmetic standard & Nitro list prices from ProfileCord.
// Caches parsed prices in memory for 6 hours and fails gracefully if unreachable.

export type ProfileCordPrice = {
  name: string;
  standardPrice: number;
  nitroPrice: number | null;
  currencySymbol: string;
  category: string;
};

const SOURCES = [
  { url: 'https://profilecord.com/decorations/', category: 'avatar-decorations' },
  { url: 'https://profilecord.com/effects/', category: 'profile-effects' },
  { url: 'https://profilecord.com/nameplates/', category: 'nameplates' },
  { url: 'https://profilecord.com/frames/', category: 'other' },
] as const;

const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
let cachedMap: { at: number; byName: Map<string, ProfileCordPrice> } | null = null;
let inflight: Promise<Map<string, ProfileCordPrice>> | null = null;

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&#x27;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .trim();
}

export function normalizeProductKey(name: string): string {
  return decodeHtmlEntities(name)
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function parsePriceNumber(text: string): { value: number | null; symbol: string } {
  const m = text.match(/([€$£])?\s*(\d+(?:\.\d{1,2})?)/);
  if (!m) return { value: null, symbol: '$' };
  const value = Number(m[2]);
  return {
    value: Number.isFinite(value) ? value : null,
    symbol: m[1] || '€',
  };
}

export async function getProfileCordPrices(): Promise<Map<string, ProfileCordPrice>> {
  const now = Date.now();
  if (cachedMap && now - cachedMap.at < CACHE_TTL_MS) {
    return cachedMap.byName;
  }
  if (inflight) return inflight;

  inflight = (async () => {
    const map = new Map<string, ProfileCordPrice>();
    const results = await Promise.allSettled(
      SOURCES.map(async (src) => {
        const res = await fetch(src.url, {
          headers: { Accept: 'text/html', 'User-Agent': 'Decors-Marketplace/1.0' },
          signal: AbortSignal.timeout(15000),
        });
        if (!res.ok) return;
        const html = await res.text();
        const pattern = /<b>([^<]+)<\/b><small>([^<]*?)(?:<em>([^<]+)<\/em>)?<\/small>/g;
        for (const match of html.matchAll(pattern)) {
          const rawName = decodeHtmlEntities(match[1] ?? '');
          const stdRaw = decodeHtmlEntities(match[2] ?? '').replace(/·/g, '').trim();
          const nitroRaw = match[3] ? decodeHtmlEntities(match[3]) : '';
          const std = parsePriceNumber(stdRaw);
          if (!rawName || std.value == null) continue;
          const nitro = nitroRaw ? parsePriceNumber(nitroRaw) : { value: null, symbol: std.symbol };
          const key = normalizeProductKey(rawName);
          if (!map.has(key)) {
            map.set(key, {
              name: rawName,
              standardPrice: std.value,
              nitroPrice: nitro.value,
              currencySymbol: std.symbol,
              category: src.category,
            });
          }
        }
      }),
    );
    void results;
    if (map.size > 0 || !cachedMap) {
      cachedMap = { at: Date.now(), byName: map };
    }
    return cachedMap?.byName ?? map;
  })();

  try {
    return await inflight;
  } finally {
    inflight = null;
  }
}
