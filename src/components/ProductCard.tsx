import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { availabilityOf, formatPrice, type ProductSummary } from "@/lib/catalog";

export function RarityBadge({ name, color }: { name: string | null; color: string | null }) {
  if (!name) return null;
  const c = color && /^#[0-9a-fA-F]{3,8}$/.test(color) ? color : "var(--primary-glow)";
  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium"
      style={{
        borderColor: `color-mix(in oklab, ${c} 55%, transparent)`,
        backgroundColor: `color-mix(in oklab, ${c} 14%, transparent)`,
        color: c,
      }}
    >
      <span className="size-1.5 rounded-full" style={{ backgroundColor: c }} aria-hidden="true" />
      {name}
    </span>
  );
}

export function AvailabilityPill({ label, tone }: { label: string; tone: "ok" | "warn" | "off" }) {
  const cls = {
    ok: "border-success/35 bg-success/10 text-success",
    warn: "border-warning/35 bg-warning/10 text-warning",
    off: "border-border bg-muted/60 text-muted-foreground",
  }[tone];
  return <span className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-medium ${cls}`}>{label}</span>;
}

export function ProductImage({ src, alt, eager = false, className = "" }: { src: string | null; alt: string; eager?: boolean; className?: string }) {
  if (!src) {
    return <div className={`flex items-center justify-center text-xs text-muted-foreground ${className}`}>No image</div>;
  }
  return (
    <img
      src={src}
      alt={alt}
      loading={eager ? "eager" : "lazy"}
      decoding="async"
      width={320}
      height={320}
      className={`object-contain ${className}`}
    />
  );
}

export function ProductCard({ product }: { product: ProductSummary }) {
  const availability = availabilityOf(product);
  const glow = product.rarity_color ?? "var(--primary)";
  return (
    <article className="glass card-hover group relative flex flex-col overflow-hidden rounded-2xl">
      <Link
        to="/product/$productId"
        params={{ productId: product.id }}
        className="relative block aspect-square overflow-hidden"
        aria-label={`View ${product.name}`}
      >
        <div
          className="absolute inset-0 opacity-60 transition-opacity duration-500 group-hover:opacity-100"
          style={{ background: `radial-gradient(circle at 50% 60%, color-mix(in oklab, ${glow} 38%, transparent), transparent 65%)` }}
        />
        <ProductImage
          src={product.image_card ?? product.image_render}
          alt={product.name}
          className="relative size-full p-6 transition-transform duration-500 group-hover:scale-110"
        />
        {product.source === "api" && !product.in_current_shop && (
          <span className="absolute left-3 top-3 rounded-full bg-background/80 px-2.5 py-0.5 text-[11px] font-semibold text-muted-foreground backdrop-blur">
            Left the shop
          </span>
        )}
        {product.badge && (
          <span className="absolute right-3 top-3 rounded-full bg-gradient-primary px-2.5 py-0.5 text-[11px] font-semibold text-primary-foreground">
            {product.badge}
          </span>
        )}
      </Link>
      <div className="flex flex-1 flex-col gap-3 p-4">
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-xs text-muted-foreground">{product.type}</span>
          <RarityBadge name={product.rarity_name} color={product.rarity_color} />
        </div>
        <h3 className="line-clamp-2 min-h-[2.75rem] font-display text-base font-semibold leading-snug">{product.name}</h3>
        <div className="mt-auto flex items-end justify-between gap-2">
          <div className="min-w-0">
            <p className="truncate font-display text-lg font-bold">{formatPrice(product)}</p>
            <AvailabilityPill label={availability.label} tone={availability.tone} />
          </div>
          <Button asChild size="sm" variant="secondary" className="shrink-0">
            <Link to="/product/$productId" params={{ productId: product.id }}>
              View Details
            </Link>
          </Button>
        </div>
      </div>
    </article>
  );
}

export function ProductGridSkeleton({ count = 8 }: { count?: number }) {
  return (
    <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-4" aria-busy="true" aria-label="Loading products">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="glass overflow-hidden rounded-2xl">
          <div className="shimmer aspect-square" />
          <div className="space-y-3 p-4">
            <div className="shimmer h-3 w-1/2 rounded" />
            <div className="shimmer h-4 w-4/5 rounded" />
            <div className="shimmer h-8 w-full rounded" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function PageLoader() {
  return (
    <div className="flex min-h-[50vh] items-center justify-center" role="status" aria-label="Loading">
      <div className="relative size-14">
        <div className="absolute inset-0 animate-spin rounded-full border-2 border-primary/20 border-t-primary-glow" />
        <div className="absolute inset-3 animate-pulse rounded-full bg-gradient-primary opacity-70 blur-sm" />
      </div>
    </div>
  );
}
