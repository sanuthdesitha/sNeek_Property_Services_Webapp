/// <reference lib="webworker" />
export {};
import {
  CLEAR_ACCOUNT_CACHES_MESSAGE,
  RETIRED_API_CACHES,
  clearAccountCaches,
  deleteCaches,
  isAccountBoundaryRequest,
} from "../lib/pwa/account-caches";

declare const self: ServiceWorkerGlobalScope;

// Security review 2026-12-14. The worker no longer caches `/api/*`; remove
// what an older worker cached there. Other caches are left alone here.
self.addEventListener("activate", (event) => {
  event.waitUntil(deleteCaches(caches, RETIRED_API_CACHES).catch(() => []));
});

// Signing out or in: clear cached signed-in data so the next person on this
// browser cannot be shown it offline. The request itself is not answered
// here (no respondWith), so it continues to the network as before.
self.addEventListener("fetch", (event) => {
  let url: URL;
  try {
    url = new URL(event.request.url);
  } catch {
    return;
  }
  if (!isAccountBoundaryRequest(url, self.location.origin)) return;
  event.waitUntil(clearAccountCaches(caches).catch(() => []));
});

// A page that sees the signed-in person change asks for the same clean-up.
self.addEventListener("message", (event) => {
  const data = event.data as { type?: unknown } | null;
  if (!data || data.type !== CLEAR_ACCOUNT_CACHES_MESSAGE) return;
  event.waitUntil(clearAccountCaches(caches).catch(() => []));
});
