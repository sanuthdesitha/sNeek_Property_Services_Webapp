import "server-only";
import { NextResponse } from "next/server";
import { logger } from "@/lib/logger";
import { getClientIp, rateLimit } from "./rate-limit";
import { sharedRateLimit, type SharedRateLimit } from "./shared-rate-limit";

/**
 * Limits for the no-login routes (security review 2026-12-14). Counts are
 * shared by every app container (RateLimitWindow). If the database cannot
 * count, the per-process limiter takes over, so a public form keeps working
 * and is still limited.
 */
export const PUBLIC_LIMITS = {
  contact: { limit: 5, windowMs: 10 * 60_000 },
  lead: { limit: 8, windowMs: 10 * 60_000 },
  uploads: { limit: 10, windowMs: 10 * 60_000 },
  // The home page re-prices as a visitor changes the form, so this one is generous.
  quote: { limit: 120, windowMs: 10 * 60_000 },
  campaign: { limit: 20, windowMs: 10 * 60_000 },
  hiringApply: { limit: 5, windowMs: 60 * 60_000 },
  hiringRead: { limit: 120, windowMs: 10 * 60_000 },
  feedback: { limit: 10, windowMs: 10 * 60_000 },
  rating: { limit: 10, windowMs: 10 * 60_000 },
  quizRead: { limit: 60, windowMs: 10 * 60_000 },
  quizSubmit: { limit: 5, windowMs: 60 * 60_000 },
  quoteAddon: { limit: 5, windowMs: 60 * 60_000 },
  quoteRespond: { limit: 10, windowMs: 60 * 60_000 },
  agent: { limit: 120, windowMs: 60_000 },
} as const satisfies Record<string, SharedRateLimit>;

export type PublicLimitName = keyof typeof PUBLIC_LIMITS;

/** Count one request; true when it is over the limit. `subject` narrows the key (a link token, an email). */
export async function publicRateLimited(name: PublicLimitName, who: string, subject?: string): Promise<{ limited: boolean; retryAfterSec: number }> {
  const opts = PUBLIC_LIMITS[name];
  const key = `public:${name}:${who}${subject ? `:${subject}` : ""}`;
  try {
    const result = await sharedRateLimit(key, opts);
    return { limited: !result.ok, retryAfterSec: result.retryAfterSec };
  } catch (err) {
    logger.warn({ err, name }, "public rate limit: shared count failed; using the per-process limit");
    const local = rateLimit(key, opts);
    return { limited: !local.ok, retryAfterSec: local.retryAfterSec };
  }
}

export function tooManyRequests(retryAfterSec: number, message = "Too many requests. Please try again shortly.") {
  return NextResponse.json({ error: message }, { status: 429, headers: { "Retry-After": String(Math.max(1, retryAfterSec)) } });
}

/** The common case: limit by the caller's address; returns the 429 response, or null to continue. */
export async function limitPublicRequest(req: Request, name: PublicLimitName, subject?: string): Promise<NextResponse | null> {
  const { limited, retryAfterSec } = await publicRateLimited(name, getClientIp(req), subject);
  return limited ? tooManyRequests(retryAfterSec) : null;
}
