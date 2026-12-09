// Client-safe catalogue types and helpers shared by pages and server code.
export const CATEGORIES = [
  { slug: "avatar-decorations", label: "Avatar Decorations" },
  { slug: "profile-effects", label: "Profile Effects" },
  { slug: "nameplates", label: "Nameplates" },
  { slug: "bundles", label: "Bundles" },
  { slug: "other", label: "Other Cosmetics" },
] as const;

export type CategorySlug = (typeof CATEGORIES)[number]["slug"];

export const ATTRIBUTION = { text: "Data from itemshop.gg", url: "https://itemshop.gg/discord" };

export function categoryForType(type: string | null | undefined): CategorySlug {
  const t = (type ?? "").toLowerCase();
  if (t.includes("bundle")) return "bundles";
  if (t.includes("avatar") || t.includes("decoration")) return "avatar-decorations";
  if (t.includes("effect")) return "profile-effects";
  if (t.includes("nameplate")) return "nameplates";
  return "other";
}

export function categoryLabel(slug: string): string {
  return CATEGORIES.find((c) => c.slug === slug)?.label ?? "Other Cosmetics";
}

const RARITY_ORDER = ["common", "uncommon", "rare", "epic", "legendary", "mythic", "exotic"];
export function rarityRank(name: string | null | undefined): number {
  if (!name) return 0;
  const i = RARITY_ORDER.indexOf(name.toLowerCase());
  return i === -1 ? 1 : i + 1;
}

export type ProductSummary = {
  id: string;
  source: string;
  name: string;
  type: string;
  category: string;
  rarity_name: string | null;
  rarity_color: string | null;
  rarity_rank?: number;
  price_amount: number | null;
  price_label: string | null;
  price_currency: string | null;
  usd_price: number | null;
  nitro_price_usd?: number | null;
  override_price_usd?: number | null;
  image_card: string | null;
  image_render: string | null;
  badge: string | null;
  section_title: string | null;
  available_until: string | null;
  until_label: string | null;
  sold_out: boolean;
  upcoming: boolean;
  in_current_shop: boolean;
  stock: number | null;
  hidden?: boolean;
  description?: string | null;
  contents?: string[];
  first_seen_at?: string | null;
  position?: number;
};

export const PRODUCT_SUMMARY_COLUMNS =
  "id,source,name,type,category,rarity_name,rarity_color,price_amount,price_label,price_currency,usd_price,image_card,image_render,badge,section_title,available_until,until_label,sold_out,upcoming,in_current_shop,stock";

export type PriceLike = Pick<ProductSummary, "price_amount" | "price_label" | "price_currency" | "usd_price">;

export function formatUsd(n: number): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n);
}

/** The price shown to shoppers: a USD price when one exists, otherwise the recorded in-app price. */
export function formatPrice(p: PriceLike): string {
  if (p.usd_price != null) return formatUsd(Number(p.usd_price));
  if (p.price_amount != null) {
    return `${new Intl.NumberFormat("en-US").format(Number(p.price_amount))} ${p.price_currency ?? ""}`.trim();
  }
  return p.price_label ?? "Price unavailable";
}

export type Availability = { label: string; tone: "ok" | "warn" | "off"; inStock: boolean };

export function availabilityOf(
  p: Pick<ProductSummary, "sold_out" | "upcoming" | "in_current_shop" | "stock" | "source">,
): Availability {
  if (p.sold_out) return { label: "Sold out", tone: "off", inStock: false };
  if (p.stock === 0) return { label: "Out of stock", tone: "off", inStock: false };
  if (p.source === "api" && !p.in_current_shop) return { label: "No longer in shop", tone: "off", inStock: false };
  if (p.upcoming) return { label: "Coming soon", tone: "warn", inStock: false };
  return { label: "Available", tone: "ok", inStock: true };
}

/** Rule: an item can be added to the cart only when it is in stock and has a USD price. */
export function isPurchasable(
  p: Pick<ProductSummary, "sold_out" | "upcoming" | "in_current_shop" | "stock" | "source" | "usd_price">,
): boolean {
  return availabilityOf(p).inStock && p.usd_price != null && Number(p.usd_price) > 0;
}

export const ORDER_STAGES = [
  { key: "order_received", label: "Order Received" },
  { key: "payment_confirmed", label: "Payment Confirmed" },
  { key: "awaiting_fulfillment", label: "Awaiting Fulfillment" },
  { key: "processing", label: "Processing" },
  { key: "completed", label: "Completed" },
] as const;
export const FAILED_STAGE = { key: "failed_refunded", label: "Failed / Refunded" } as const;
export type OrderStatus = (typeof ORDER_STAGES)[number]["key"] | "failed_refunded";
export const ORDER_STATUS_KEYS = [...ORDER_STAGES.map((s) => s.key), FAILED_STAGE.key] as unknown as [OrderStatus, ...OrderStatus[]];

export function orderStatusLabel(status: string): string {
  if (status === FAILED_STAGE.key) return FAILED_STAGE.label;
  return ORDER_STAGES.find((s) => s.key === status)?.label ?? status;
}

export const PAYMENT_METHODS = [
  { key: "USDT", label: "USDT", network: "Tron (TRC-20)", providerTicker: "usdttrc20", decimals: 2 },
  { key: "BTC", label: "Bitcoin", network: "Bitcoin", providerTicker: "btc", decimals: 8 },
  { key: "ETH", label: "Ethereum", network: "Ethereum (ERC-20)", providerTicker: "eth", decimals: 8 },
  { key: "LTC", label: "Litecoin", network: "Litecoin", providerTicker: "ltc", decimals: 8 },
  { key: "SOL", label: "Solana", network: "Solana", providerTicker: "sol", decimals: 6 },
  { key: "USDC", label: "USDC", network: "Ethereum (ERC-20)", providerTicker: "usdc", decimals: 2 },
] as const;
export type PaymentMethodKey = (typeof PAYMENT_METHODS)[number]["key"];
export const PAYMENT_METHOD_KEYS = PAYMENT_METHODS.map((m) => m.key) as [PaymentMethodKey, ...PaymentMethodKey[]];

export const MAX_QUANTITY = 10;
