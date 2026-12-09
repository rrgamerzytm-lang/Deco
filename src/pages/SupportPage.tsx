import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Search } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Pill } from "@/components/admin/ui";
import { Faq } from "@/components/Faq";
import { areaClass, Field, fieldClass, Page } from "@/components/Page";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/lib/auth";
import { createSupportTicket, trackOwnTicket, type SupportTicketRecord } from "@/lib/firestore.service";
import { formatDateTime } from "@/lib/format";

const CATEGORIES = [
  { value: "general", label: "General question" },
  { value: "order", label: "An order" },
  { value: "payment", label: "A payment" },
  { value: "delivery", label: "Delivery" },
  { value: "other", label: "Something else" },
] as const;

type Category = (typeof CATEGORIES)[number]["value"];

export function SupportPage() {
  const { user, displayName } = useAuth();
  const queryClient = useQueryClient();
  const [form, setForm] = useState({
    name: displayName ?? "",
    email: user?.email ?? "",
    category: "general" as Category,
    orderNumber: "",
    subject: "",
    message: "",
  });
  const [sent, setSent] = useState<string | null>(null);

  const [trackRef, setTrackRef] = useState("");
  const [trackEmail, setTrackEmail] = useState(user?.email ?? "");
  const [trackedTicket, setTrackedTicket] = useState<SupportTicketRecord | null | undefined>(undefined);

  useEffect(() => {
    if (user) {
      setForm((f) => ({
        ...f,
        name: f.name || displayName || "",
        email: f.email || user.email || "",
      }));
      setTrackEmail((prev) => prev || user.email || "");
    }
  }, [user, displayName]);

  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));

  const ticket = useMutation({
    mutationFn: async () => {
      if (!user) throw new Error("Please sign in to submit a support request.");
      return await createSupportTicket({
        userId: user.uid,
        name: form.name,
        email: form.email,
        category: form.category,
        orderNumber: form.orderNumber,
        subject: form.subject,
        message: form.message,
      });
    },
    onSuccess: async (ticketNumber) => {
      setSent(ticketNumber);
      setForm((f) => ({ ...f, orderNumber: "", subject: "", message: "" }));
      await queryClient.invalidateQueries({ queryKey: ["my-tickets"] });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Please check the form and try again."),
  });

  const lookup = useMutation({
    mutationFn: async () => {
      if (!user) throw new Error("Sign in to track your support tickets.");
      return await trackOwnTicket(user.uid, trackRef, trackEmail);
    },
    onSuccess: (result) => {
      setTrackedTicket(result);
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not look up that ticket."),
  });

  return (
    <Page title="Support" intro="Send us a message and keep the reference you get back to follow the reply.">
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-6">
          <section className="glass rounded-2xl p-5">
            {!user ? (
              <div className="py-6 text-center">
                <h2 className="text-lg font-semibold">Sign in to contact support</h2>
                <p className="mt-2 text-sm text-muted-foreground">
                  Support requests are tied to your account so only you and our team can read them.
                </p>
                <Button asChild variant="glow" className="mt-4">
                  <Link to="/auth" search={{ redirect: "/support" }}>
                    Sign in
                  </Link>
                </Button>
              </div>
            ) : sent ? (
              <div className="py-8 text-center">
                <h2 className="text-xl font-bold">Request sent</h2>
                <p className="mt-2 text-sm text-muted-foreground">Your reference is</p>
                <p className="mt-1 font-mono text-lg font-semibold">{sent}</p>
                <Button variant="glass" className="mt-5" onClick={() => setSent(null)}>
                  Send another
                </Button>
              </div>
            ) : (
              <form
                className="space-y-4"
                onSubmit={(e) => {
                  e.preventDefault();
                  ticket.mutate();
                }}
              >
                <Field label="Your name">
                  <input
                    className={fieldClass}
                    required
                    minLength={2}
                    maxLength={80}
                    value={form.name}
                    onChange={(e) => set({ name: e.target.value })}
                  />
                </Field>
                <Field label="Email">
                  <input
                    type="email"
                    className={fieldClass}
                    required
                    maxLength={200}
                    value={form.email}
                    onChange={(e) => set({ email: e.target.value })}
                  />
                </Field>
                <Field label="What is this about?">
                  <select
                    className={fieldClass}
                    value={form.category}
                    onChange={(e) => set({ category: e.target.value as Category })}
                  >
                    {CATEGORIES.map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Order number (optional)">
                  <input
                    className={fieldClass}
                    maxLength={40}
                    value={form.orderNumber}
                    onChange={(e) => set({ orderNumber: e.target.value })}
                  />
                </Field>
                <Field label="Subject">
                  <input
                    className={fieldClass}
                    required
                    minLength={4}
                    maxLength={140}
                    value={form.subject}
                    onChange={(e) => set({ subject: e.target.value })}
                  />
                </Field>
                <Field label="Message">
                  <textarea
                    className={areaClass}
                    required
                    minLength={10}
                    maxLength={3000}
                    value={form.message}
                    onChange={(e) => set({ message: e.target.value })}
                  />
                </Field>
                <Button type="submit" variant="glow" disabled={ticket.isPending}>
                  {ticket.isPending ? "Sending…" : "Send request"}
                </Button>
              </form>
            )}
          </section>

          <section className="glass rounded-2xl p-5">
            <h2 className="text-lg font-semibold">Track a ticket</h2>
            <p className="mt-1 text-xs text-muted-foreground">Enter your ticket reference (e.g. TKT-XXXX) and email.</p>
            <form
              className="mt-4 space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                lookup.mutate();
              }}
            >
              <Field label="Ticket reference">
                <input
                  className={fieldClass}
                  required
                  minLength={5}
                  maxLength={40}
                  placeholder="TKT-XXXXXXXX"
                  value={trackRef}
                  onChange={(e) => setTrackRef(e.target.value)}
                />
              </Field>
              <Field label="Email">
                <input
                  type="email"
                  className={fieldClass}
                  required
                  maxLength={200}
                  value={trackEmail}
                  onChange={(e) => setTrackEmail(e.target.value)}
                />
              </Field>
              <Button type="submit" variant="glass" disabled={lookup.isPending || !user}>
                <Search className="size-4" /> {lookup.isPending ? "Checking…" : "Check status"}
              </Button>
            </form>

            {trackedTicket === null && (
              <p className="mt-4 text-sm text-muted-foreground">No matching ticket found for your account.</p>
            )}
            {trackedTicket && (
              <div className="mt-4 rounded-xl border border-border bg-muted/20 p-4 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono font-semibold">{trackedTicket.ticketNumber}</span>
                  <Pill tone={trackedTicket.status === "open" ? "warn" : "ok"}>{trackedTicket.status}</Pill>
                </div>
                <p className="mt-2 font-medium">{trackedTicket.subject}</p>
                <p className="mt-1 text-xs text-muted-foreground">Updated {formatDateTime(trackedTicket.updatedAt)}</p>
                {trackedTicket.adminReply && (
                  <p className="mt-2 rounded-lg bg-primary/10 p-2 text-xs text-foreground">
                    Reply: {trackedTicket.adminReply}
                  </p>
                )}
              </div>
            )}
          </section>
        </div>

        <section>
          <h2 className="mb-3 text-lg font-semibold">Frequently asked questions</h2>
          <Faq />
        </section>
      </div>
    </Page>
  );
}
