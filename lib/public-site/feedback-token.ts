import { randomBytes } from "crypto";

/**
 * Client feedback links (security review 2026-12-14). New links carry 32
 * random bytes. Existing links keep working: the database default (a cuid)
 * and the earlier re-issued form ("tk_" + 18 random bytes) are still found
 * by an exact lookup. The shape check only keeps junk away from the database.
 */
export function newFeedbackToken(): string {
  return `fb_${randomBytes(32).toString("base64url")}`;
}

export function isFeedbackTokenShape(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{20,80}$/.test(value);
}
