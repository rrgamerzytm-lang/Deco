import { BadgeCheck } from "lucide-react";
import { formatDate } from "@/lib/format";
import { Stars, type PublicReview } from "./Stars";

export function ReviewCard({ review }: { review: PublicReview }) {
  return (
    <figure className="glass flex h-full flex-col gap-3 rounded-2xl p-5">
      <div className="flex items-center justify-between gap-3">
        <Stars value={review.rating} />
        {review.verified_purchase && (
          <span className="inline-flex items-center gap-1 rounded-full bg-success/15 px-2 py-0.5 text-[11px] font-semibold text-success">
            <BadgeCheck className="size-3" /> Verified purchase
          </span>
        )}
      </div>
      <blockquote className="flex-1 text-sm leading-relaxed text-foreground/90">{review.body}</blockquote>
      <figcaption className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="truncate font-semibold text-foreground">{review.display_name}</span>
        <time dateTime={review.created_at}>{formatDate(review.created_at)}</time>
      </figcaption>
    </figure>
  );
}
