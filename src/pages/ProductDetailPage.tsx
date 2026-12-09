import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { ShoppingCart } from "lucide-react";
import { toast } from "sonner";
import { Attribution } from "@/components/Attribution";
import { AvailabilityPill, PageLoader, ProductCard, ProductImage, RarityBadge } from "@/components/ProductCard";
import { Button } from "@/components/ui/button";
import { useCart } from "@/lib/cart";
import { availabilityOf, categoryLabel, formatPrice, isPurchasable } from "@/lib/catalog";
import { getProductDetail } from "@/lib/catalog.client";

export function ProductDetailPage() {
  const { productId } = useParams({ from: "/product/$productId" });
  const { data, isPending } = useQuery({
    queryKey: ["product", productId],
    queryFn: () => getProductDetail(productId),
  });
  const { add } = useCart();

  if (isPending) return <PageLoader />;

  if (!data?.product) {
    return (
      <div className="mx-auto max-w-xl px-4 py-24 text-center">
        <h1 className="text-2xl font-bold">Product not found</h1>
        <Button asChild variant="glow" className="mt-6">
          <Link to="/shop">Back to shop</Link>
        </Button>
      </div>
    );
  }

  const p = data.product;
  const availability = availabilityOf(p);
  const canBuy = isPurchasable(p);
  const glow = p.rarity_color ?? "var(--primary)";

  return (
    <div className="page-enter mx-auto max-w-7xl px-4 py-10 sm:px-6">
      <Link to="/shop" className="text-sm text-muted-foreground hover:text-foreground">
        ← Back to shop
      </Link>
      <div className="mt-6 grid gap-8 lg:grid-cols-2">
        <div className="glass relative aspect-square overflow-hidden rounded-3xl">
          <div
            className="absolute inset-0"
            style={{
              background: `radial-gradient(circle at 50% 55%, color-mix(in oklab, ${glow} 40%, transparent), transparent 65%)`,
            }}
          />
          <ProductImage src={p.image_render ?? p.image_card} alt={p.name} eager className="relative size-full p-10" />
        </div>
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-3">
            <RarityBadge name={p.rarity_name} color={p.rarity_color} />
            <AvailabilityPill label={availability.label} tone={availability.tone} />
          </div>
          <h1 className="text-3xl font-bold sm:text-4xl">{p.name}</h1>
          <div className="space-y-1">
            <p className="font-display text-3xl font-bold text-gradient">{formatPrice(p)}</p>
            {p.price_currency === "Orbs" && p.price_amount != null && (
              <p className="text-xs text-muted-foreground">
                Discord Orbs: {p.price_amount.toLocaleString("en-US")} Orbs
              </p>
            )}
          </div>

          <dl className="glass grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-2 rounded-2xl p-5 text-sm">
            <dt className="text-muted-foreground">Product ID</dt>
            <dd className="truncate font-mono">{p.id}</dd>
            <dt className="text-muted-foreground">Category</dt>
            <dd>{categoryLabel(p.category)}</dd>
            <dt className="text-muted-foreground">Type</dt>
            <dd>{p.type}</dd>
            {p.section_title && (
              <>
                <dt className="text-muted-foreground">Collection</dt>
                <dd>{p.section_title}</dd>
              </>
            )}
          </dl>

          <p className="leading-relaxed text-muted-foreground">
            {p.description ??
              `${p.name} is a Discord ${p.type.toLowerCase()}${p.section_title ? ` from the ${p.section_title} collection` : ""}.`}
          </p>

          {p.contents.length > 0 && (
            <div>
              <h2 className="mb-2 font-semibold">Bundle contents</h2>
              <ul className="list-inside list-disc text-sm text-muted-foreground">
                {p.contents.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
            </div>
          )}

          <Button
            variant="glow"
            size="lg"
            disabled={!canBuy}
            onClick={() => {
              add({
                id: p.id,
                name: p.name,
                type: p.type,
                image: p.image_card ?? p.image_render,
                price: Number(p.usd_price),
              });
              toast.success(`${p.name} added to your cart`);
            }}
          >
            <ShoppingCart /> Add to Cart
          </Button>
          {!canBuy && (
            <p className="text-sm text-muted-foreground">
              {availability.inStock
                ? "This item is currently priced in Orbs only and doesn't have a USD price configured yet."
                : "This item can't be purchased right now."}
            </p>
          )}
          <Attribution sync={data.sync} />
        </div>
      </div>

      {data.related.length > 0 && (
        <section className="mt-16">
          <h2 className="mb-6 text-2xl font-bold">Related products</h2>
          <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-4">
            {data.related.map((r) => (
              <ProductCard key={r.id} product={r} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
