import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ProductImage } from "@/components/ProductCard";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { CATEGORIES, formatPrice, type ProductSummary } from "@/lib/catalog";
import { fetchMergedCatalogue } from "@/lib/catalog.client";
import {
  deleteManualProductAdmin,
  listAllFirestoreProductsAdmin,
  saveProductAdmin,
} from "@/lib/firestore.service";
import { areaClass, fieldClass, PanelState, Pill } from "./ui";

type Draft = {
  id: string | null;
  source: string;
  name: string;
  type: string;
  category: string;
  rarityName: string;
  rarityColor: string;
  priceUsd: string;
  imageUrl: string;
  description: string;
  hidden: boolean;
  stock: string;
  apiItemBase: ProductSummary | null;
};

const emptyDraft: Draft = {
  id: null,
  source: "manual",
  name: "",
  type: "Avatar Decoration",
  category: "avatar-decorations",
  rarityName: "",
  rarityColor: "",
  priceUsd: "",
  imageUrl: "",
  description: "",
  hidden: false,
  stock: "",
  apiItemBase: null,
};

const PAGE_SIZE = 25;

export function ProductsPanel() {
  const [term, setTerm] = useState("");
  const [q, setQ] = useState("");
  const [source, setSource] = useState("");
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<Draft | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const queryClient = useQueryClient();

  const productsQuery = useQuery({
    queryKey: ["admin", "products", q, source, page],
    queryFn: async () => {
      const [merged, fsAll] = await Promise.all([
        fetchMergedCatalogue(),
        listAllFirestoreProductsAdmin().catch(() => []),
      ]);
      const byId = new Map<string, ProductSummary>(merged.items.map((p) => [p.id, p]));
      for (const fp of fsAll) {
        const existing = byId.get(fp.id);
        byId.set(fp.id, existing ? { ...existing, ...fp, usd_price: fp.override_price_usd ?? existing.usd_price ?? fp.usd_price } : fp);
      }
      let list = [...byId.values()];
      if (source === "api" || source === "manual") list = list.filter((p) => p.source === source);
      if (source === "hidden") list = list.filter((p) => Boolean(p.hidden));
      const cleanQ = q.trim().toLowerCase();
      if (cleanQ) list = list.filter((p) => p.name.toLowerCase().includes(cleanQ));
      list.sort((a, b) => (a.source === "manual" ? -1 : 1) - (b.source === "manual" ? -1 : 1) || (a.position ?? 0) - (b.position ?? 0) || a.name.localeCompare(b.name));
      const total = list.length;
      const items = list.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
      return { items, total, pageSize: PAGE_SIZE };
    },
  });

  const del = useMutation({
    mutationFn: (id: string) => deleteManualProductAdmin(id),
    onSuccess: async () => {
      toast.success("Product deleted.");
      setConfirmDeleteId(null);
      await queryClient.invalidateQueries({ queryKey: ["admin"] });
      await queryClient.invalidateQueries({ queryKey: ["products"] });
    },
    onError: () => toast.error("Could not delete that product."),
  });

  const list = productsQuery.data?.items ?? [];
  const total = productsQuery.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <form
          className="flex flex-1 flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setQ(term);
            setPage(1);
          }}
        >
          <input
            className={`${fieldClass} max-w-xs`}
            placeholder="Search products"
            value={term}
            onChange={(e) => setTerm(e.target.value)}
          />
          <select
            className={`${fieldClass} max-w-44`}
            value={source}
            onChange={(e) => {
              setSource(e.target.value);
              setPage(1);
            }}
          >
            <option value="">All products</option>
            <option value="api">From itemshop.gg</option>
            <option value="manual">Added by you</option>
            <option value="hidden">Hidden</option>
          </select>
          <Button type="submit" variant="glass">
            Filter
          </Button>
        </form>
        <Button variant="glow" onClick={() => setEditing(emptyDraft)}>
          <Plus className="size-4" /> Add product
        </Button>
      </div>

      <PanelState loading={productsQuery.isPending} error={productsQuery.isError} empty={list.length === 0 && "No products match."}>
        <ul className="space-y-2">
          {list.map((p) => (
            <li key={p.id} className="glass grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 rounded-2xl p-3">
              <ProductImage src={p.image_card ?? p.image_render} alt={p.name} className="size-12 rounded-xl bg-muted/40 p-1" />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="truncate font-medium">{p.name}</span>
                  <Pill tone={p.source === "manual" ? "ok" : "muted"}>
                    {p.source === "manual" ? "Manual" : "itemshop.gg"}
                  </Pill>
                  {p.hidden && <Pill tone="warn">Hidden</Pill>}
                  {p.sold_out && <Pill tone="off">Sold out</Pill>}
                  {p.source === "api" && !p.in_current_shop && <Pill>Left shop</Pill>}
                </div>
                <div className="truncate text-xs text-muted-foreground">
                  {p.type} · {formatPrice(p)}
                  {p.stock != null && ` · ${p.stock} in stock`}
                </div>
              </div>
              <div className="flex items-center gap-1">
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`Edit ${p.name}`}
                  onClick={() =>
                    setEditing({
                      id: p.id,
                      source: p.source,
                      name: p.name,
                      type: p.type,
                      category: p.category,
                      rarityName: p.rarity_name ?? "",
                      rarityColor: p.rarity_color ?? "",
                      priceUsd: (p.override_price_usd ?? p.usd_price) != null ? String(p.override_price_usd ?? p.usd_price) : "",
                      imageUrl: p.image_card ?? "",
                      description: p.description ?? "",
                      hidden: Boolean(p.hidden),
                      stock: p.stock != null ? String(p.stock) : "",
                      apiItemBase: p.source === "api" ? p : null,
                    })
                  }
                >
                  <Pencil className="size-4" />
                </Button>
                {p.source === "manual" &&
                  (confirmDeleteId === p.id ? (
                    <Button
                      variant="destructive"
                      size="sm"
                      disabled={del.isPending}
                      onClick={() => del.mutate(p.id)}
                    >
                      Confirm
                    </Button>
                  ) : (
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`Delete ${p.name}`}
                      onClick={() => setConfirmDeleteId(p.id)}
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  ))}
              </div>
            </li>
          ))}
        </ul>
      </PanelState>

      {pages > 1 && (
        <div className="flex items-center justify-center gap-4 pt-2">
          <Button variant="glass" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
            Previous
          </Button>
          <span className="text-sm text-muted-foreground">
            Page {page} of {pages}
          </span>
          <Button variant="glass" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>
            Next
          </Button>
        </div>
      )}

      {editing && <ProductDialog initial={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function ProductDialog({ initial, onClose }: { initial: Draft; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [d, setD] = useState(initial);
  const manual = d.source === "manual";
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setD((prev) => ({ ...prev, [key]: value }));

  const save = useMutation({
    mutationFn: async () => {
      const price = d.priceUsd.trim() === "" ? null : Number(d.priceUsd);
      const stock = d.stock.trim() === "" ? null : Math.floor(Number(d.stock));
      if (price !== null && (!Number.isFinite(price) || price < 0)) throw new Error("Enter a valid price.");
      if (stock !== null && (!Number.isFinite(stock) || stock < 0)) throw new Error("Enter a valid stock number.");
      await saveProductAdmin({
        id: d.id,
        source: d.source,
        name: d.name,
        type: d.type,
        category: d.category,
        rarityName: d.rarityName,
        rarityColor: d.rarityColor,
        priceUsd: price,
        imageUrl: d.imageUrl,
        description: d.description,
        hidden: d.hidden,
        stock,
        apiItemBase: d.apiItemBase,
      });
    },
    onSuccess: async () => {
      toast.success("Product saved.");
      await queryClient.invalidateQueries({ queryKey: ["admin"] });
      await queryClient.invalidateQueries({ queryKey: ["products"] });
      onClose();
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Please check the details and try again."),
  });

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{d.id ? `Edit ${initial.name}` : "Add product"}</DialogTitle>
          <DialogDescription>
            {manual
              ? "Products you add appear in the shop next to the live catalogue."
              : "The name, picture and Discord price come from itemshop.gg. You can override your store USD price, description, stock and visibility."}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          {manual && (
            <>
              <label className="block text-sm">
                <span className="mb-1 block text-muted-foreground">Name</span>
                <input
                  className={fieldClass}
                  required
                  minLength={2}
                  maxLength={120}
                  value={d.name}
                  onChange={(e) => set("name", e.target.value)}
                />
              </label>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block text-sm">
                  <span className="mb-1 block text-muted-foreground">Type</span>
                  <input
                    className={fieldClass}
                    required
                    minLength={2}
                    maxLength={60}
                    value={d.type}
                    onChange={(e) => set("type", e.target.value)}
                  />
                </label>
                <label className="block text-sm">
                  <span className="mb-1 block text-muted-foreground">Category</span>
                  <select className={fieldClass} value={d.category} onChange={(e) => set("category", e.target.value)}>
                    {CATEGORIES.map((c) => (
                      <option key={c.slug} value={c.slug}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block text-sm">
                  <span className="mb-1 block text-muted-foreground">Rarity (optional)</span>
                  <input
                    className={fieldClass}
                    maxLength={40}
                    placeholder="Legendary"
                    value={d.rarityName}
                    onChange={(e) => set("rarityName", e.target.value)}
                  />
                </label>
                <label className="block text-sm">
                  <span className="mb-1 block text-muted-foreground">Rarity colour (optional)</span>
                  <input
                    className={fieldClass}
                    placeholder="#a855f7"
                    pattern="#[0-9a-fA-F]{6}"
                    value={d.rarityColor}
                    onChange={(e) => set("rarityColor", e.target.value)}
                  />
                </label>
              </div>
              <label className="block text-sm">
                <span className="mb-1 block text-muted-foreground">Picture link (optional)</span>
                <input
                  className={fieldClass}
                  type="url"
                  maxLength={500}
                  placeholder="https://…"
                  value={d.imageUrl}
                  onChange={(e) => set("imageUrl", e.target.value)}
                />
              </label>
            </>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-sm">
              <span className="mb-1 block text-muted-foreground">Your price in USD{manual ? "" : " (override)"}</span>
              <input
                className={fieldClass}
                inputMode="decimal"
                placeholder="4.99"
                value={d.priceUsd}
                onChange={(e) => set("priceUsd", e.target.value)}
              />
            </label>
            <label className="block text-sm">
              <span className="mb-1 block text-muted-foreground">Stock (blank = unlimited)</span>
              <input
                className={fieldClass}
                inputMode="numeric"
                value={d.stock}
                onChange={(e) => set("stock", e.target.value)}
              />
            </label>
          </div>
          <label className="block text-sm">
            <span className="mb-1 block text-muted-foreground">Description (optional)</span>
            <textarea
              className={areaClass}
              maxLength={2000}
              value={d.description}
              onChange={(e) => set("description", e.target.value)}
            />
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="size-4 accent-primary"
              checked={d.hidden}
              onChange={(e) => set("hidden", e.target.checked)}
            />
            Hide from the shop
          </label>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="glow" disabled={save.isPending}>
              {save.isPending ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
