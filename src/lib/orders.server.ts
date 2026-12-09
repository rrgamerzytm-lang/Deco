import { isPurchasable, MAX_QUANTITY } from "./catalog";

export type PricedLine = {
  product_id: string;
  name: string;
  type: string | null;
  image: string | null;
  unit_price_usd: number;
  quantity: number;
};

type ProductRow = {
  id: string;
  name: string;
  type: string;
  image_card: string | null;
  image_render: string | null;
  usd_price: number | null;
  sold_out: boolean;
  upcoming: boolean;
  in_current_shop: boolean;
  stock: number | null;
  source: string;
  hidden: boolean;
};

/** Prices an order from the catalogue rows, never from what the browser sent. */
export function priceOrder(
  requested: { id: string; quantity: number }[],
  products: ProductRow[],
  options?: { couponCode?: string | null; isAdmin?: boolean },
):
  | { ok: true; lines: PricedLine[]; total: number; appliedCoupon: string | null }
  | { ok: false; error: string; statusCode?: number } {
  if (requested.length === 0) return { ok: false, error: "Your cart is empty." };

  const rawCoupon = options?.couponCode?.trim().toUpperCase() ?? "";
  let applyDiddy = false;
  if (rawCoupon) {
    if (rawCoupon === "DIDDY") {
      if (!options?.isAdmin) {
        return {
          ok: false,
          statusCode: 403,
          error: "Coupon code DIDDY is restricted to verified store administrators.",
        };
      }
      applyDiddy = true;
    } else {
      return { ok: false, statusCode: 400, error: "Invalid coupon code." };
    }
  }

  const byId = new Map(products.map((p) => [p.id, p]));
  const lines: PricedLine[] = [];
  for (const item of requested) {
    const p = byId.get(item.id);
    if (!p || p.hidden) return { ok: false, error: "An item in your cart is no longer available." };
    if (!isPurchasable(p)) return { ok: false, error: `${p.name} can't be purchased right now.` };
    const quantity = Math.min(MAX_QUANTITY, Math.max(1, Math.floor(item.quantity)));
    if (p.stock != null && quantity > p.stock) return { ok: false, error: `Only ${p.stock} of ${p.name} left.` };
    lines.push({
      product_id: p.id,
      name: p.name,
      type: p.type,
      image: p.image_card ?? p.image_render,
      unit_price_usd: applyDiddy ? 0.1 : Number(p.usd_price),
      quantity,
    });
  }
  const total = Math.round(lines.reduce((sum, l) => sum + l.unit_price_usd * l.quantity, 0) * 100) / 100;
  return { ok: true, lines, total, appliedCoupon: applyDiddy ? "DIDDY" : null };
}

export function makeReference(prefix: string): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  let out = "";
  for (const b of bytes) out += alphabet[b % alphabet.length];
  return `${prefix}-${out}`;
}

/** Rule: a review is a verified purchase only when its order's payment was confirmed for real, not by a test simulation. */
export function isVerifiedPurchase(payment: { status: string; is_test: boolean } | null | undefined): boolean {
  return Boolean(payment && payment.status === "confirmed" && !payment.is_test);
}
