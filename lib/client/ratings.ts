import crypto from "crypto";
import { requireServerSecret } from "@/lib/security/server-secret";

/**
 * Rating links (owner decision 2026-12-14: they expire after 30 days).
 * New tokens are `r2.<issued seconds, base 36>.<hmac>` and are good for 30
 * days from issue. Older tokens (a bare 64-character hmac) carry no date, so
 * they are good until 33 days after the job's date: the email goes out three
 * days after the clean.
 */
export const RATING_LINK_DAYS = 30;
const LEGACY_GRACE_DAYS = RATING_LINK_DAYS + 3;
const DAY_MS = 86_400_000;

export type RatingTokenStatus = "valid" | "expired" | "invalid";

function ratingSecret(): string {
  return requireServerSecret([process.env.RATING_TOKEN_SECRET, process.env.NEXTAUTH_SECRET], "sneek-rating", "Rating links");
}

function hmac(payload: string): string {
  return crypto.createHmac("sha256", ratingSecret()).update(payload).digest("hex");
}

function sameText(expected: string, presented: string): boolean {
  const a = Buffer.from(expected);
  const b = Buffer.from(presented);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** A rating link token issued now (or at `issuedAt`). */
export function buildRatingToken(jobId: string, clientId: string, issuedAt: Date = new Date()): string {
  const issued = Math.floor(issuedAt.getTime() / 1000).toString(36);
  return `r2.${issued}.${hmac(`r2:${jobId}:${clientId}:${issued}`)}`;
}

/** Whether a presented token is good for this job and client, and still in date. */
export function ratingTokenStatus(
  jobId: string,
  clientId: string,
  presented: string,
  context: { jobDate: Date | null; now?: Date },
): RatingTokenStatus {
  const now = (context.now ?? new Date()).getTime();
  const parts = presented.split(".");
  if (parts.length === 3 && parts[0] === "r2" && /^[0-9a-z]{1,10}$/.test(parts[1])) {
    if (!sameText(hmac(`r2:${jobId}:${clientId}:${parts[1]}`), parts[2])) return "invalid";
    const issuedMs = parseInt(parts[1], 36) * 1000;
    if (!Number.isFinite(issuedMs) || issuedMs > now + 5 * 60_000) return "invalid";
    return now - issuedMs <= RATING_LINK_DAYS * DAY_MS ? "valid" : "expired";
  }
  if (!/^[0-9a-f]{64}$/.test(presented)) return "invalid";
  if (!sameText(hmac(`${jobId}:${clientId}`), presented)) return "invalid";
  if (!context.jobDate) return "expired";
  return now - context.jobDate.getTime() <= LEGACY_GRACE_DAYS * DAY_MS ? "valid" : "expired";
}
