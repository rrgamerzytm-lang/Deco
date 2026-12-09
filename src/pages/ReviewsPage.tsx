import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Page } from "@/components/Page";
import { ReviewCard } from "@/components/ReviewCard";
import { Button } from "@/components/ui/button";
import { getApprovedReviews } from "@/lib/firestore.service";

export function ReviewsPage() {
  const { data: reviews = [], isPending } = useQuery({
    queryKey: ["public-reviews"],
    queryFn: () => getApprovedReviews(100),
  });

  return (
    <Page
      title="Customer reviews & vouches"
      intro="Feedback approved by moderators. Verified purchase badges appear only on orders with non-test confirmed payments."
      width="max-w-7xl"
    >
      {isPending ? (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i} className="glass shimmer h-40 rounded-2xl" />
          ))}
        </div>
      ) : reviews.length === 0 ? (
        <div className="glass rounded-2xl p-10 text-center">
          <p className="text-muted-foreground">No reviews have been published yet.</p>
          <Button asChild variant="glow" className="mt-5">
            <Link to="/account">Leave a review from your account</Link>
          </Button>
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {reviews.map((r) => (
            <ReviewCard
              key={r.id}
              review={{
                id: r.id,
                display_name: r.displayName,
                rating: r.rating,
                body: r.body,
                verified_purchase: r.verifiedPurchase,
                created_at: r.createdAt,
              }}
            />
          ))}
        </div>
      )}
    </Page>
  );
}
