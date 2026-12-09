import type { ReactNode } from "react";

export const fieldClass =
  "h-10 w-full rounded-lg border border-input bg-background/60 px-3 text-sm text-foreground outline-hidden focus-visible:ring-2 focus-visible:ring-ring";
export const areaClass = `${fieldClass} h-auto min-h-28 py-2`;

/** Shared frame for content pages: title, optional intro, then the page body. */
export function Page({ title, intro, children, width = "max-w-5xl" }: { title: string; intro?: ReactNode; children: ReactNode; width?: string }) {
  return (
    <div className={`page-enter mx-auto ${width} px-4 py-10 sm:px-6`}>
      <h1 className="text-3xl font-bold sm:text-4xl">{title}</h1>
      {intro && <p className="mt-2 max-w-2xl text-sm text-muted-foreground">{intro}</p>}
      <div className="mt-8">{children}</div>
    </div>
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block space-y-1.5 text-sm">
      <span className="font-medium text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}

export function pageHead(title: string, description: string, noindex = false) {
  return {
    meta: [
      { title },
      { name: "description", content: description },
      { property: "og:title", content: title },
      { property: "og:description", content: description },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      ...(noindex ? [{ name: "robots", content: "noindex" }] : []),
    ],
  };
}

export function PageError({ message }: { message: string }) {
  return <p className="mx-auto max-w-xl px-4 py-24 text-center text-muted-foreground">{message}</p>;
}
