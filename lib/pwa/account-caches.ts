/**
 * Service-worker caches that can hold one signed-in person's data
 * (security review 2026-12-14). PURE apart from the Cache Storage passed in,
 * so the service worker and the page share it.
 *
 * - No longer written at all (`/api/*` is network-only): "apis" (next-pwa's
 *   default API cache) and "cleaner-jobs-cache". These are deleted whenever
 *   the new worker activates.
 * - Still written for offline use, cleared when the person changes (sign-out,
 *   sign-in, a different account on this browser): signed-in pages and their
 *   router data, the start page, same-origin data files and cross-origin
 *   answers (signed storage links). Precached app files, static assets and
 *   fonts are kept, and IndexedDB (drafts, evidence) is never touched.
 */

export const RETIRED_API_CACHES = ["apis", "cleaner-jobs-cache"] as const;

export const ACCOUNT_DATA_CACHES = [
  ...RETIRED_API_CACHES,
  "pages",
  "pages-rsc",
  "pages-rsc-prefetch",
  "start-url",
  "next-data",
  "static-data-assets",
  "cross-origin",
] as const;

/** Message a page posts to the worker to clear the caches above. */
export const CLEAR_ACCOUNT_CACHES_MESSAGE = "sneek:clear-account-caches";

/**
 * Same-origin requests after which the cached data belongs to someone else:
 * signing out (next-auth's POST and the app's own sign-out) and completing a
 * sign-in.
 */
export function isAccountBoundaryRequest(url: URL, origin: string): boolean {
  if (url.origin !== origin) return false;
  const path = url.pathname;
  return path === "/api/auth/signout"
    || path === "/api/auth/local-signout"
    || path.startsWith("/api/auth/callback/");
}

export type CacheStorageLike = Pick<CacheStorage, "keys" | "delete">;

/** Delete the named caches that exist; returns the names deleted. */
export async function deleteCaches(storage: CacheStorageLike, names: readonly string[]): Promise<string[]> {
  const wanted = new Set(names);
  const existing = await storage.keys();
  const deleted: string[] = [];
  for (const name of existing) {
    if (!wanted.has(name)) continue;
    if (await storage.delete(name)) deleted.push(name);
  }
  return deleted;
}

export function clearAccountCaches(storage: CacheStorageLike): Promise<string[]> {
  return deleteCaches(storage, ACCOUNT_DATA_CACHES);
}
