import { ExternalLink, RefreshCw, TriangleAlert } from "lucide-react";
import type { SyncInfo } from "@/lib/catalog.client";
import { ATTRIBUTION } from "@/lib/catalog";
import { formatDateTime } from "@/lib/format";

/** Required wherever itemshop.gg data is shown: a visible link back, plus when it was last refreshed. */
export function Attribution({ sync, className = "" }: { sync?: SyncInfo | undefined; className?: string }) {
  return (
    <div className={`flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground ${className}`}>
      <a
        href={sync?.attributionUrl ?? ATTRIBUTION.url}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center gap-1 font-medium text-primary-glow underline-offset-4 hover:underline"
      >
        {ATTRIBUTION.text}
        <ExternalLink className="size-3" />
      </a>
      {sync && (
        <span className="inline-flex items-center gap-1">
          <RefreshCw className="size-3" />
          Last updated {formatDateTime(sync.lastSuccessAt)}
        </span>
      )}
      {sync?.stale && (
        <span className="inline-flex items-center gap-1 text-warning">
          <TriangleAlert className="size-3" />
          Live data is temporarily unavailable — showing the last saved shop.
        </span>
      )}
    </div>
  );
}
