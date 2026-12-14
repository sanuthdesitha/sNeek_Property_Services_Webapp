import "server-only";
import { db } from "@/lib/db";

/**
 * Fixed-window counters shared by every app replica (security review
 * 2026-12-14). The in-memory limiter in ./rate-limit.ts is per process, so a
 * restart or a second container reset it; these live in the RateLimitWindow
 * table and are incremented atomically, so parallel requests cannot slip
 * past the limit. Each call counts, allowed or not.
 */
export type SharedRateLimit = { limit: number; windowMs: number };
export type SharedRateLimitResult = { ok: boolean; count: number; retryAfterSec: number };

function windowStartFor(now: Date, windowMs: number): Date {
  return new Date(Math.floor(now.getTime() / windowMs) * windowMs);
}

function retryAfter(now: Date, windowStart: Date, windowMs: number): number {
  return Math.max(1, Math.ceil((windowStart.getTime() + windowMs - now.getTime()) / 1000));
}

/** Count one request against `key`; ok is false once the window's count passes the limit. */
export async function sharedRateLimit(key: string, opts: SharedRateLimit, now = new Date()): Promise<SharedRateLimitResult> {
  const windowStart = windowStartFor(now, opts.windowMs);
  const rows = await db.$queryRaw<{ count: number }[]>`
    INSERT INTO "RateLimitWindow" ("key", "windowStart", "count") VALUES (${key}, ${windowStart}, 1)
    ON CONFLICT ("key", "windowStart") DO UPDATE SET "count" = "RateLimitWindow"."count" + 1
    RETURNING "count"`;
  if (Math.random() < 0.01) {
    void db.$executeRaw`DELETE FROM "RateLimitWindow" WHERE "windowStart" < ${new Date(now.getTime() - 2 * 86_400_000)}`.catch(() => undefined);
  }
  const count = Number(rows[0]?.count ?? Number.POSITIVE_INFINITY);
  const ok = count <= opts.limit;
  return { ok, count, retryAfterSec: ok ? 0 : retryAfter(now, windowStart, opts.windowMs) };
}

/** The current window's count without adding to it. */
export async function peekSharedRateLimit(key: string, opts: SharedRateLimit, now = new Date()): Promise<SharedRateLimitResult> {
  const windowStart = windowStartFor(now, opts.windowMs);
  const row = await db.rateLimitWindow.findUnique({ where: { key_windowStart: { key, windowStart } }, select: { count: true } });
  const count = row?.count ?? 0;
  const ok = count < opts.limit;
  return { ok, count, retryAfterSec: ok ? 0 : retryAfter(now, windowStart, opts.windowMs) };
}

/** Forget the current window for these keys (after a successful sign-in). */
export async function resetSharedRateLimit(keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  await db.rateLimitWindow.deleteMany({ where: { key: { in: keys } } });
}
