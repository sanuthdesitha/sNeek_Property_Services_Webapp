import "server-only";
import { assertSafePublicUrl } from "@/lib/security/ssrf";

/**
 * One outbound GET of a URL someone saved (security review 2026-12-14: the
 * quote reference image and shopping-receipt URLs were fetched by the server
 * without an address check).
 *
 * The same address rule as the calendar feeds (`assertSafePublicUrl`: https,
 * public addresses after DNS resolution, no localhost / private / link-local
 * / metadata addresses), plus:
 *  - redirects are refused, not followed, so a public address cannot hand the
 *    request on to an internal one;
 *  - a time limit that covers reading the body, not only the headers;
 *  - a byte limit, checked on the declared length and while reading.
 *
 * Known gap (as for the feeds): DNS can change between the check and the
 * connection. Refusing redirects keeps that window to the first request.
 */

export type SafeFetchLimits = {
  maxBytes: number;
  timeoutMs: number;
  /** Plain http, only for saved data that predates the https rule. */
  allowHttp?: boolean;
  /** Content types accepted (lower-case, parameters removed). */
  acceptContentType?: (contentType: string) => boolean;
};

export type SafeFetchRefusal =
  | "ADDRESS_NOT_ALLOWED"
  | "REDIRECT_REFUSED"
  | "HTTP_ERROR"
  | "TOO_LARGE"
  | "WRONG_TYPE"
  | "EMPTY"
  | "TIMEOUT"
  | "NETWORK";

export type SafeFetchResult =
  | { ok: true; bytes: Buffer; contentType: string | null }
  | { ok: false; reason: SafeFetchRefusal; status?: number };

export type SafeFetchDeps = {
  fetch: typeof fetch;
  checkUrl: (url: string, options: { allowHttp?: boolean }) => Promise<URL>;
};

const defaultDeps: SafeFetchDeps = {
  fetch: (input, init) => fetch(input, init),
  checkUrl: assertSafePublicUrl,
};

function normalizedContentType(raw: string | null): string | null {
  if (!raw) return null;
  const type = raw.split(";")[0].trim().toLowerCase();
  return type || null;
}

async function readBounded(body: ReadableStream<Uint8Array>, maxBytes: number): Promise<Buffer | "TOO_LARGE"> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > maxBytes) return "TOO_LARGE";
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return Buffer.concat(chunks, length);
}

export async function fetchPublicUrlBytes(rawUrl: string, limits: SafeFetchLimits, deps: SafeFetchDeps = defaultDeps): Promise<SafeFetchResult> {
  let url: URL;
  try {
    url = await deps.checkUrl(rawUrl, { allowHttp: limits.allowHttp });
  } catch {
    return { ok: false, reason: "ADDRESS_NOT_ALLOWED" };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), limits.timeoutMs);
  try {
    const response = await deps.fetch(url.toString(), {
      method: "GET",
      redirect: "manual",
      cache: "no-store",
      signal: controller.signal,
    });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => undefined);
      return { ok: false, reason: "REDIRECT_REFUSED", status: response.status };
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => undefined);
      return { ok: false, reason: "HTTP_ERROR", status: response.status };
    }
    const contentType = normalizedContentType(response.headers.get("content-type"));
    if (limits.acceptContentType && (!contentType || !limits.acceptContentType(contentType))) {
      await response.body.cancel().catch(() => undefined);
      return { ok: false, reason: "WRONG_TYPE" };
    }
    const declared = Number(response.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > limits.maxBytes) {
      await response.body.cancel().catch(() => undefined);
      return { ok: false, reason: "TOO_LARGE" };
    }
    const bytes = await readBounded(response.body, limits.maxBytes);
    if (bytes === "TOO_LARGE") return { ok: false, reason: "TOO_LARGE" };
    if (bytes.length === 0) return { ok: false, reason: "EMPTY" };
    return { ok: true, bytes, contentType };
  } catch {
    return { ok: false, reason: controller.signal.aborted ? "TIMEOUT" : "NETWORK" };
  } finally {
    clearTimeout(timer);
  }
}
