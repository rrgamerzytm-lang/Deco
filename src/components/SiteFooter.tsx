import { Link } from "@tanstack/react-router";
import { ATTRIBUTION } from "@/lib/catalog";
import { Logo } from "./Logo";

export function SiteFooter() {
  return (
    <footer className="mt-24 border-t border-border bg-background/60">
      <div className="mx-auto grid max-w-7xl gap-10 px-4 py-12 sm:px-6 md:grid-cols-[1.4fr_1fr_1fr_1fr]">
        <div className="space-y-3">
          <Logo />
          <p className="max-w-xs text-sm text-muted-foreground">
            A marketplace for Discord avatar decorations, profile effects, nameplates and bundles.
          </p>
          <p className="text-xs text-muted-foreground">Decors is not affiliated with or endorsed by Discord Inc.</p>
        </div>
        <FooterColumn title="Marketplace">
          <Link to="/shop">Browse shop</Link>
          <Link to="/history">Past shops</Link>
          <Link to="/reviews">Reviews</Link>
          <Link to="/cart">Cart</Link>
        </FooterColumn>
        <FooterColumn title="Help">
          <Link to="/support">Support</Link>
          <Link to="/" hash="faq">
            FAQ
          </Link>
        </FooterColumn>
        <FooterColumn title="Data">
          <a href={ATTRIBUTION.url} target="_blank" rel="noopener noreferrer">
            {ATTRIBUTION.text}
          </a>
        </FooterColumn>
      </div>
      <div className="border-t border-border py-5 text-center text-xs text-muted-foreground">
        © 2026 Decors. Payments are in test mode.
      </div>
    </footer>
  );
}

function FooterColumn({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <h3 className="mb-3 text-sm font-semibold">{title}</h3>
      <div className="flex flex-col gap-2 text-sm text-muted-foreground [&_a]:transition-colors [&_a:hover]:text-foreground">{children}</div>
    </div>
  );
}
