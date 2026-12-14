/**
 * Headers for report HTML served for viewing (job, QA and damage reports,
 * quote HTML fallbacks). Security review 2026-12-14.
 *
 * Report HTML carries text people typed (notes, comments, names). The builders
 * escape it, but the response is also locked down so that anything that slips
 * through cannot run: `sandbox` without `allow-scripts` gives the page an opaque
 * origin with scripts, forms, popups and plugins disabled, and `default-src
 * 'none'` blocks everything except images, inline styles and fonts. Framing is
 * allowed only by this site (the submission panel previews a report in a frame).
 */
export const REPORT_HTML_CSP = [
  "sandbox",
  "default-src 'none'",
  "img-src 'self' data: blob: https:",
  "media-src 'self' data: blob: https:",
  "style-src 'unsafe-inline' https://fonts.googleapis.com",
  "font-src data: https://fonts.gstatic.com",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'self'",
].join("; ");

export function reportHtmlHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": REPORT_HTML_CSP,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
    ...extra,
  };
}
