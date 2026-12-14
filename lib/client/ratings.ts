import crypto from "crypto";
import { requireServerSecret } from "@/lib/security/server-secret";

function ratingSecret(): string {
  return requireServerSecret([process.env.RATING_TOKEN_SECRET, process.env.NEXTAUTH_SECRET], "sneek-rating", "Rating links");
}

export function buildRatingToken(jobId: string, clientId: string) {
  return crypto.createHmac("sha256", ratingSecret()).update(`${jobId}:${clientId}`).digest("hex");
}

/** Constant-time check of a rating link's token. */
export function ratingTokenMatches(jobId: string, clientId: string, presented: string): boolean {
  const expected = Buffer.from(buildRatingToken(jobId, clientId));
  const given = Buffer.from(presented);
  return expected.length === given.length && crypto.timingSafeEqual(expected, given);
}
