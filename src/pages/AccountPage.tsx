import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Pill, StatusBadge } from "@/components/admin/ui";
import { areaClass, Field, fieldClass, Page, PageError } from "@/components/Page";
import { PageLoader } from "@/components/ProductCard";
import { Stars } from "@/components/Stars";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/lib/auth";
import { formatUsd } from "@/lib/catalog";
import {
  getMyOrdersFromFirestore,
  getMyReviewsFromFirestore,
  getMyTicketsFromFirestore,
  submitCustomerReview,
  updateOwnProfile,
} from "@/lib/firestore.service";
import { formatDate } from "@/lib/format";
import { invoiceStatusLabel, invoiceStatusTone } from "@/lib/payments.types";

export function AccountPage() {
  const { user, displayName, isAdmin, sendVerification, refreshProfile } = useAuth();
  const queryClient = useQueryClient();

  const ordersQ = useQuery({
    queryKey: ["orders", "mine", user?.uid],
    queryFn: () => getMyOrdersFromFirestore(user!.uid),
    enabled: Boolean(user),
  });
  const reviewsQ = useQuery({
    queryKey: ["my-reviews", user?.uid],
    queryFn: () => getMyReviewsFromFirestore(user!.uid),
    enabled: Boolean(user),
  });
  const ticketsQ = useQuery({
    queryKey: ["my-tickets", user?.uid],
    queryFn: () => getMyTicketsFromFirestore(user!.uid),
    enabled: Boolean(user),
  });

  const [name, setName] = useState(displayName ?? "");
  const [rating, setRating] = useState(5);
  const [body, setBody] = useState("");
  const [orderId, setOrderId] = useState("");

  useEffect(() => {
    if (displayName) setName((prev) => prev || displayName);
  }, [displayName]);

  const profileMut = useMutation({
    mutationFn: () => updateOwnProfile(user!.uid, name),
    onSuccess: async () => {
      toast.success("Profile saved.");
      await refreshProfile();
    },
    onError: () => toast.error("Could not save your profile. Names need 2 to 40 characters."),
  });

  const reviewMut = useMutation({
    mutationFn: () =>
      submitCustomerReview({
        userId: user!.uid,
        displayName: displayName ?? user?.email?.split("@")[0] ?? "Customer",
        rating,
        body,
        orderId: orderId || null,
      }),
    onSuccess: async () => {
      toast.success("Thanks! Your review will appear once approved.");
      setBody("");
      setOrderId("");
      await queryClient.invalidateQueries({ queryKey: ["my-reviews"] });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Reviews need at least 10 characters."),
  });

  if (!user) return null;
  if (ordersQ.isPending && reviewsQ.isPending) return <PageLoader />;
  if (ordersQ.isError) return <PageError message="Your account couldn't be loaded. Please try again." />;

  const orders = ordersQ.data ?? [];
  const reviews = reviewsQ.data ?? [];
  const tickets = ticketsQ.data ?? [];

  return (
    <Page title="My account" intro={user.email ?? undefined}>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="space-y-6">
          <section className="glass rounded-2xl p-5">
            <h2 className="text-lg font-semibold">Order history</h2>
            {orders.length === 0 ? (
              <p className="mt-3 text-sm text-muted-foreground">
                No orders yet.{" "}
                <Link to="/shop" className="text-primary-glow underline-offset-4 hover:underline">
                  Browse the shop
                </Link>
              </p>
            ) : (
              <ul className="mt-4 space-y-3">
                {orders.map((o) => (
                  <li key={o.id} className="rounded-xl border border-border bg-muted/20 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono font-semibold">{o.orderNumber}</span>
                        <StatusBadge status={o.status} />
                        <Pill tone={invoiceStatusTone(o.paymentStatus)}>
                          {invoiceStatusLabel(o.paymentStatus)}
                        </Pill>
                      </div>
                      <span className="font-display font-bold">{formatUsd(o.totalUsd)}</span>
                    </div>
                    {o.items && o.items.length > 0 && (
                      <p className="mt-2 truncate text-xs text-muted-foreground">
                        {o.items.map((i) => `${i.name} ×${i.quantity}`).join(", ")}
                      </p>
                    )}
                    <div className="mt-3 flex items-center justify-between text-xs text-muted-foreground">
                      <span>{formatDate(o.createdAt)}</span>
                      <Link
                        to="/orders/$orderId"
                        params={{ orderId: o.id }}
                        className="font-medium text-primary-glow hover:underline"
                      >
                        View order details →
                      </Link>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="glass rounded-2xl p-5">
            <h2 className="text-lg font-semibold">Leave a review</h2>
            <form
              className="mt-4 space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                reviewMut.mutate();
              }}
            >
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Rating">
                  <select
                    className={fieldClass}
                    value={rating}
                    onChange={(e) => setRating(Number(e.target.value))}
                  >
                    {[5, 4, 3, 2, 1].map((n) => (
                      <option key={n} value={n}>
                        {n} Star{n === 1 ? "" : "s"}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Related order (optional)">
                  <select className={fieldClass} value={orderId} onChange={(e) => setOrderId(e.target.value)}>
                    <option value="">General review</option>
                    {orders.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.orderNumber} ({formatUsd(o.totalUsd)})
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
              <Field label="Your review">
                <textarea
                  className={areaClass}
                  required
                  minLength={10}
                  maxLength={1000}
                  placeholder="Share your experience with Decors..."
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                />
              </Field>
              <Button type="submit" variant="glow" disabled={reviewMut.isPending}>
                {reviewMut.isPending ? "Submitting…" : "Submit review"}
              </Button>
            </form>

            {reviews.length > 0 && (
              <div className="mt-6 border-t border-border pt-4">
                <h3 className="text-sm font-semibold">Your reviews</h3>
                <ul className="mt-3 space-y-2.5">
                  {reviews.map((r) => (
                    <li key={r.id} className="rounded-xl border border-border bg-muted/20 p-3 text-sm">
                      <div className="flex flex-wrap items-center gap-2">
                        <Stars value={r.rating} />
                        <Pill tone={r.status === "approved" ? "ok" : r.status === "rejected" ? "off" : "warn"}>
                          {r.status}
                        </Pill>
                        <span className="ml-auto text-xs text-muted-foreground">{formatDate(r.createdAt)}</span>
                      </div>
                      <p className="mt-2 text-muted-foreground">{r.body}</p>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>

          <section className="glass rounded-2xl p-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-lg font-semibold">Support tickets</h2>
              <Link to="/support" className="text-xs font-medium text-primary-glow hover:underline">
                New request
              </Link>
            </div>
            {tickets.length === 0 ? (
              <p className="mt-3 text-sm text-muted-foreground">No support requests yet.</p>
            ) : (
              <ul className="mt-3 space-y-2.5">
                {tickets.map((t) => (
                  <li key={t.id} className="rounded-xl border border-border bg-muted/20 p-3 text-sm">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-semibold">{t.ticketNumber}</span>
                      <Pill tone={t.status === "open" ? "warn" : "ok"}>{t.status}</Pill>
                      <span className="ml-auto text-xs text-muted-foreground">{formatDate(t.createdAt)}</span>
                    </div>
                    <p className="mt-1 font-medium">{t.subject}</p>
                    {t.adminReply && (
                      <p className="mt-2 rounded-lg bg-primary/10 p-2 text-xs text-foreground">
                        Support reply: {t.adminReply}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        <aside className="space-y-4 self-start">
          <section className="glass rounded-2xl p-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-lg font-semibold">Profile</h2>
              {isAdmin && <Pill tone="ok">Admin</Pill>}
            </div>
            <form
              className="mt-4 space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                profileMut.mutate();
              }}
            >
              <Field label="Display name">
                <input
                  className={fieldClass}
                  required
                  minLength={2}
                  maxLength={40}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </Field>
              <Button type="submit" variant="glow" className="w-full" disabled={profileMut.isPending}>
                {profileMut.isPending ? "Saving…" : "Save profile"}
              </Button>
            </form>

            <div className="mt-4 border-t border-border pt-4 text-xs text-muted-foreground">
              <p>
                Email status:{" "}
                <span className={user.emailVerified ? "font-medium text-success" : "font-medium text-warning"}>
                  {user.emailVerified ? "Verified" : "Unverified"}
                </span>
              </p>
              {!user.emailVerified && (
                <Button
                  type="button"
                  variant="glass"
                  size="sm"
                  className="mt-2 w-full"
                  onClick={() => {
                    void sendVerification()
                      .then(() => toast.success("Verification email sent!"))
                      .catch(() => toast.error("Could not send verification email right now."));
                  }}
                >
                  Resend verification email
                </Button>
              )}
            </div>
          </section>

          {isAdmin && (
            <section className="glass rounded-2xl p-5">
              <h2 className="text-sm font-semibold">Store administration</h2>
              <p className="mt-1 text-xs text-muted-foreground">Manage products, orders, reviews, and live sync.</p>
              <Button asChild variant="glow" size="sm" className="mt-3 w-full">
                <Link to="/admin">Open Admin Dashboard</Link>
              </Button>
            </section>
          )}
        </aside>
      </div>
    </Page>
  );
}
