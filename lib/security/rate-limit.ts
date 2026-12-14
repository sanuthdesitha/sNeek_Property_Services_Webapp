/**
 * Simple in-memory fixed-window rate limiter.
 *
 * IMPORTANT: This limiter is **per-instance** — state lives in a module-level Map in
 * the current process only. It does NOT coordinate across multiple server instances
 * (serverless functions, multiple containers, etc.). For multi-instance / serverless
 * deployments, back this with a shared store such as Redis or Upstash.
 */

interface WindowEntry {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, WindowEntry>();

/**
 * Apply a fixed-window rate limit for the given key.
 *
 * @param key  Unique key for the caller/endpoint, e.g. `contact:1.2.3.4`.
 * @param opts limit = max requests allowed per window; windowMs = window length in ms.
 * @returns ok = whether the request is allowed; retryAfterSec = seconds until reset (when blocked).
 */
export function rateLimit(
  key: string,
  opts: { limit: number; windowMs: number }
): { ok: boolean; retryAfterSec: number } {
  const now = Date.now();

  // Lazy cleanup of expired entries to keep the Map bounded.
  if (buckets.size > 5000) {
    buckets.forEach((entry, k) => {
      if (entry.resetAt <= now) buckets.delete(k);
    });
  }

  const existing = buckets.get(key);
  if (!existing || existing.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + opts.windowMs });
    return { ok: true, retryAfterSec: 0 };
  }

  if (existing.count >= opts.limit) {
    return { ok: false, retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)) };
  }

  existing.count += 1;
  return { ok: true, retryAfterSec: 0 };
}

/**
 * How many proxies in front of the app append to X-Forwarded-For. The client
 * address is the entry that many places from the right: entries to its left
 * were sent by the caller and can be anything (security review 2026-12-14).
 * Default 1 (the Dokploy/Traefik proxy). Set TRUSTED_PROXY_HOPS when the app
 * sits behind more than one proxy (for example a CDN in front of Traefik).
 */
export function trustedProxyHops(): number {
  const raw = Number(process.env.TRUSTED_PROXY_HOPS ?? "1");
  return Number.isInteger(raw) && raw >= 1 && raw <= 5 ? raw : 1;
}

/** The client address from request headers, read from the trusted end of X-Forwarded-For. */
export function clientIpFromHeaders(get: (name: string) => string | null | undefined): string {
  const forwarded = get("x-forwarded-for");
  if (forwarded) {
    const hops = forwarded.split(",").map((part) => part.trim()).filter(Boolean);
    const index = hops.length - trustedProxyHops();
    const chosen = hops[Math.max(0, index)];
    if (chosen) return chosen;
  }
  const realIp = get("x-real-ip");
  if (realIp) return realIp.trim();
  return "unknown";
}

/** The client address of a request (see clientIpFromHeaders). */
export function getClientIp(req: Request): string {
  return clientIpFromHeaders((name) => req.headers.get(name));
}
