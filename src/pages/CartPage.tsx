import { Link } from "@tanstack/react-router";
import { Minus, Plus, Trash2 } from "lucide-react";
import { ProductImage } from "@/components/ProductCard";
import { Button } from "@/components/ui/button";
import { useCart } from "@/lib/cart";
import { formatUsd, MAX_QUANTITY } from "@/lib/catalog";

export function CartPage() {
  const { items, total, ready, setQuantity, remove } = useCart();
  return (
    <div className="page-enter mx-auto max-w-4xl px-4 py-10 sm:px-6">
      <h1 className="text-3xl font-bold sm:text-4xl">Your cart</h1>
      {ready && items.length === 0 ? (
        <div className="glass mt-6 rounded-2xl p-10 text-center">
          <p className="text-muted-foreground">Your cart is empty.</p>
          <Button asChild variant="glow" className="mt-5">
            <Link to="/shop">Browse Shop</Link>
          </Button>
        </div>
      ) : (
        <>
          <ul className="mt-6 space-y-3">
            {items.map((item) => (
              <li
                key={item.id}
                className="glass grid grid-cols-[auto_minmax(0,1fr)] items-center gap-4 rounded-2xl p-4 sm:grid-cols-[auto_minmax(0,1fr)_auto_auto]"
              >
                <ProductImage src={item.image} alt={item.name} className="size-20 shrink-0 rounded-xl bg-muted/40 p-2" />
                <div className="min-w-0">
                  <Link
                    to="/product/$productId"
                    params={{ productId: item.id }}
                    className="block truncate font-display font-semibold hover:underline"
                  >
                    {item.name}
                  </Link>
                  <p className="text-xs text-muted-foreground">{item.type}</p>
                  <p className="mt-1 text-sm">{formatUsd(item.price)} each</p>
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    variant="glass"
                    size="icon"
                    aria-label={`Decrease quantity of ${item.name}`}
                    disabled={item.quantity <= 1}
                    onClick={() => setQuantity(item.id, item.quantity - 1)}
                  >
                    <Minus />
                  </Button>
                  <span className="w-6 text-center font-semibold" aria-label="Quantity">
                    {item.quantity}
                  </span>
                  <Button
                    variant="glass"
                    size="icon"
                    aria-label={`Increase quantity of ${item.name}`}
                    disabled={item.quantity >= MAX_QUANTITY}
                    onClick={() => setQuantity(item.id, item.quantity + 1)}
                  >
                    <Plus />
                  </Button>
                </div>
                <div className="flex items-center justify-end gap-3">
                  <span className="font-display font-bold">{formatUsd(item.price * item.quantity)}</span>
                  <Button variant="ghost" size="icon" aria-label={`Remove ${item.name}`} onClick={() => remove(item.id)}>
                    <Trash2 />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
          <div className="glass mt-6 flex flex-wrap items-center justify-between gap-4 rounded-2xl p-5">
            <p className="font-display text-xl font-bold">Total: {formatUsd(total)}</p>
            <div className="flex flex-wrap gap-3">
              <Button asChild variant="glass">
                <Link to="/shop">Continue shopping</Link>
              </Button>
              <Button asChild variant="glow">
                <Link to="/checkout">Proceed to checkout</Link>
              </Button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
