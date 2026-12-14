// Security review 2026-12-14: signed-in `/api/*` answers are never kept in the
// service worker's Cache Storage. next-pwa's default rule cached them for a day
// ("apis", NetworkFirst) and `/api/cleaner/jobs` had its own hour-long cache,
// so the next person on a shared phone could be shown them offline. This rule
// precedes next-pwa's defaults (custom rules are matched first). Pages, static
// assets and precached files keep their offline caches; see
// lib/pwa/account-caches.ts for what is cleared when the person changes.
module.exports = [{
  urlPattern: ({ sameOrigin, url: { pathname } }) => sameOrigin && pathname.startsWith("/api/"),
  handler: "NetworkOnly",
  method: "GET",
}];
