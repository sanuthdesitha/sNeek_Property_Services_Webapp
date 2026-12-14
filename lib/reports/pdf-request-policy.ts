import { assertSafePublicUrl } from "@/lib/security/ssrf";

/**
 * What the headless browser that renders PDFs may load (security review
 * 2026-12-14). Report, invoice and payslip HTML is built from text people
 * typed; if markup ever slipped past escaping it must not be able to make the
 * server fetch internal addresses (cloud metadata, the database host) or read
 * local files into a PDF.
 *
 * - The document itself is set from memory (about:blank); no navigation.
 * - data: and blob: always load (inline images and fonts).
 * - http(s) loads only for images, fonts, stylesheets and media, and only to
 *   a public address, or to a host this deployment names for its own assets
 *   (APP_URL, NEXTAUTH_URL, S3_ENDPOINT, S3_PUBLIC_BASE_URL), which may be
 *   internal in a container network.
 * - Everything else (file:, scripts, fetch/XHR, frames, websockets) is blocked.
 */
export type PdfRequestDecision = { allow: true } | { allow: false; reason: string };

const SUBRESOURCE_TYPES: ReadonlySet<string> = new Set(["image", "font", "stylesheet", "media"]);

function hostOf(raw: string | undefined): string | null {
  if (!raw?.trim()) return null;
  try {
    return new URL(raw.trim()).host.toLowerCase();
  } catch {
    return null;
  }
}

/** Hosts this deployment serves its own assets from. */
export function pdfOwnAssetHosts(env: NodeJS.ProcessEnv = process.env): Set<string> {
  const hosts = [env.APP_URL, env.NEXTAUTH_URL, env.NEXT_PUBLIC_APP_URL, env.S3_ENDPOINT, env.S3_PUBLIC_BASE_URL]
    .map(hostOf)
    .filter((host): host is string => Boolean(host));
  return new Set(hosts);
}

export async function decidePdfRequest(
  rawUrl: string,
  resourceType: string,
  options: { isNavigation?: boolean; ownHosts?: Set<string>; checkPublic?: (url: string) => Promise<unknown> } = {},
): Promise<PdfRequestDecision> {
  if (rawUrl === "about:blank") return { allow: true };
  if (rawUrl.startsWith("data:") || rawUrl.startsWith("blob:")) return { allow: true };
  if (options.isNavigation || resourceType === "document") return { allow: false, reason: "navigation" };

  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { allow: false, reason: "unparseable address" };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return { allow: false, reason: `scheme ${url.protocol}` };
  if (!SUBRESOURCE_TYPES.has(resourceType)) return { allow: false, reason: `resource type ${resourceType}` };

  const ownHosts = options.ownHosts ?? pdfOwnAssetHosts();
  if (ownHosts.has(url.host.toLowerCase())) return { allow: true };

  try {
    await (options.checkPublic ?? ((value: string) => assertSafePublicUrl(value, { allowHttp: true })))(rawUrl);
    return { allow: true };
  } catch {
    return { allow: false, reason: "not a public address" };
  }
}

/**
 * Chromium's own sandbox. Playwright turns it off by default; it is kept off
 * only where it cannot start: when the process runs as root (the current
 * Docker image), or when PDF_CHROMIUM_SANDBOX=off is set. PDF_CHROMIUM_SANDBOX=on
 * forces it on.
 */
export function useChromiumSandbox(env: NodeJS.ProcessEnv = process.env, uid: number | null = process.getuid?.() ?? null): boolean {
  const setting = env.PDF_CHROMIUM_SANDBOX?.trim().toLowerCase();
  if (setting === "off" || setting === "false" || setting === "0") return false;
  if (setting === "on" || setting === "true" || setting === "1") return true;
  return uid !== 0;
}

/** True only when someone asked for the sandbox by name; then a failure to start it is not papered over. */
export function chromiumSandboxRequired(env: NodeJS.ProcessEnv = process.env): boolean {
  const setting = env.PDF_CHROMIUM_SANDBOX?.trim().toLowerCase();
  return setting === "on" || setting === "true" || setting === "1";
}
