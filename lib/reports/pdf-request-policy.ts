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

export const PDF_ADDRESS_CHECK_TIMEOUT_MS = 5_000;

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

  // The address check resolves the host name; a resolver that does not answer
  // must not hold the render, so it is bounded and then refused.
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      (options.checkPublic ?? ((value: string) => assertSafePublicUrl(value, { allowHttp: true })))(rawUrl),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("address check timed out")), PDF_ADDRESS_CHECK_TIMEOUT_MS); }),
    ]);
    return { allow: true };
  } catch (err) {
    return { allow: false, reason: err instanceof Error && err.message === "address check timed out" ? "address check timed out" : "not a public address" };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Chromium's own sandbox. Playwright turns it off by default; it is kept off
 * where it cannot run: when the process runs as root, inside a container
 * (2026-12-19: in the production Docker image a sandboxed Chromium started and
 * then hung opening the page, so every PDF timed out), or when
 * PDF_CHROMIUM_SANDBOX=off is set. PDF_CHROMIUM_SANDBOX=on forces it on.
 */
export function useChromiumSandbox(
  env: NodeJS.ProcessEnv = process.env,
  uid: number | null = process.getuid?.() ?? null,
  inContainer = false,
): boolean {
  const setting = env.PDF_CHROMIUM_SANDBOX?.trim().toLowerCase();
  if (setting === "off" || setting === "false" || setting === "0") return false;
  if (setting === "on" || setting === "true" || setting === "1") return true;
  return uid !== 0 && !inContainer;
}

/** True inside Docker (or a similar container runtime). */
export function runningInContainer(fileExists: (path: string) => boolean): boolean {
  return fileExists("/.dockerenv") || fileExists("/run/.containerenv");
}

/** True only when someone asked for the sandbox by name; then a failure to start it is not papered over. */
export function chromiumSandboxRequired(env: NodeJS.ProcessEnv = process.env): boolean {
  const setting = env.PDF_CHROMIUM_SANDBOX?.trim().toLowerCase();
  return setting === "on" || setting === "true" || setting === "1";
}
