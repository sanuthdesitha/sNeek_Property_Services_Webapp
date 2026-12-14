import { format } from "date-fns";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { ratingTokenStatus } from "@/lib/client/ratings";
import { RatingPage } from "@/components/public/rating-page";

export default async function PublicRatingPage({
  params,
  searchParams,
}: {
  params: { jobId: string };
  searchParams: { token?: string };
}) {
  const job = await db.job.findUnique({
    where: { id: params.jobId },
    select: {
      id: true,
      jobType: true,
      scheduledDate: true,
      property: { select: { name: true, clientId: true } },
      satisfactionRating: { select: { score: true, comment: true } },
    },
  });

  if (!job?.id || !job.property?.clientId) {
    notFound();
  }

  const token = typeof searchParams?.token === "string" ? searchParams.token.trim() : "";
  const valid = token.length > 0 && ratingTokenStatus(job.id, job.property.clientId, token, { jobDate: job.scheduledDate }) === "valid";

  return (
    <RatingPage
      jobId={job.id}
      token={token}
      valid={valid}
      // Without a valid link, nothing about the job is sent to the browser.
      propertyName={valid ? job.property.name : ""}
      serviceLabel={valid ? job.jobType.replace(/_/g, " ") : ""}
      scheduledDateLabel={valid ? format(new Date(job.scheduledDate), "dd MMM yyyy") : ""}
      initialScore={valid ? job.satisfactionRating?.score ?? null : null}
      initialComment={valid ? job.satisfactionRating?.comment ?? "" : ""}
    />
  );
}
