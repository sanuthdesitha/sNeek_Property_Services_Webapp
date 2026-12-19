import type { Page, BrowserContext } from "playwright";
import { s3 } from "@/lib/s3";
import { logger } from "@/lib/logger";
import { describePdfFailure } from "@/lib/reports/pdf-failure";
import { existsSync } from "node:fs";
import { decidePdfRequest, pdfOwnAssetHosts, useChromiumSandbox, chromiumSandboxRequired, runningInContainer } from "@/lib/reports/pdf-request-policy";

type PdfOptions = Parameters<Page["pdf"]>[0];

const hasStorageConfig = Boolean(
  process.env.S3_BUCKET_NAME &&
    process.env.AWS_ACCESS_KEY_ID &&
    process.env.AWS_SECRET_ACCESS_KEY
);

const PDF_IMAGE_MAX_DIMENSION = Number(process.env.PDF_IMAGE_MAX_DIMENSION ?? 1024);
const PDF_IMAGE_QUALITY = Number(process.env.PDF_IMAGE_QUALITY ?? 75);
const PDF_FETCH_TIMEOUT_MS = Number(process.env.PDF_FETCH_TIMEOUT_MS ?? 12000);
const PDF_RENDER_TIMEOUT_MS = Number(process.env.PDF_RENDER_TIMEOUT_MS ?? 30000);
const PDF_IMAGE_WAIT_TIMEOUT_MS = Number(process.env.PDF_IMAGE_WAIT_TIMEOUT_MS ?? 20000);
const PDF_TOTAL_TIMEOUT_MS = Number(process.env.PDF_TOTAL_TIMEOUT_MS ?? 90_000);

/**
 * Single-flight semaphore — serializes ALL Chromium launches across the
 * process. Without this, 10 concurrent report.generate jobs would spawn
 * 10 Chromium processes that compete for CPU and combined easily pin a
 * small VPS at 100%. Each PDF now waits its turn; throughput drops a
 * little but CPU stays sane.
 */
let pdfLock: Promise<void> = Promise.resolve();

/**
 * What the last render did, step by step, so the PDF check can say where a
 * slow or stuck render spent its time (2026-12-19: production renders took
 * 90 seconds and the step was unknown).
 */
export type PdfRenderDiagnostics = {
  context: string;
  startedAt: string;
  queuedMs: number;
  ok: boolean;
  reason: string | null;
  steps: { step: string; sandbox: boolean; ms: number }[];
  /** The step that was running when the render failed or timed out. */
  stuckAt: string | null;
  /** Images still not loaded when the page was printed (left out of the PDF); null = not counted. */
  imagesNotLoaded: number | null;
};
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

let lastRender: PdfRenderDiagnostics | null = null;
let currentRender: PdfRenderDiagnostics | null = null;

export function lastPdfRenderDiagnostics(): PdfRenderDiagnostics | null {
  return lastRender ? { ...lastRender, steps: [...lastRender.steps] } : null;
}

// Steps are written to the render they belong to (captured when its attempt
// starts), so a late step from an expired attempt never lands in a later render.
function markStep(diag: PdfRenderDiagnostics | null, step: string, sandbox: boolean, startedAt: number) {
  diag?.steps.push({ step, sandbox, ms: Date.now() - startedAt });
}

function beginStep(diag: PdfRenderDiagnostics | null, step: string) {
  if (diag) diag.stuckAt = step;
}
function acquirePdfLock(): Promise<() => void> {
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  const prev = pdfLock;
  pdfLock = next;
  return prev.then(() => release);
}

type SharpModule = import("sharp").SharpConstructor;

let sharpModulePromise: Promise<SharpModule | null> | null = null;

type FetchedBody = { ok: boolean; status: number; body: Buffer };

/**
 * Fetch a URL and read its whole body within `timeoutMs` (2026-12-19: the
 * limit used to cover only the response headers, so a slow image download
 * from storage could hang a render with nothing to stop it).
 */
async function fetchBodyWithTimeout(url: string, timeoutMs: number, outer?: AbortSignal): Promise<FetchedBody> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onOuterAbort = () => controller.abort();
  if (outer?.aborted) controller.abort();
  outer?.addEventListener("abort", onOuterAbort, { once: true });
  try {
    const response = await fetch(url, { signal: controller.signal, cache: "no-store" });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return { ok: false, status: response.status, body: Buffer.alloc(0) };
    }
    return { ok: true, status: response.status, body: Buffer.from(await response.arrayBuffer()) };
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener("abort", onOuterAbort);
  }
}

/** Set once a sandboxed start has failed in this process (see renderPdf launch). */
let sandboxUnavailable = false;

async function loadSharp(): Promise<SharpModule | null> {
  if (!sharpModulePromise) {
    sharpModulePromise = import("sharp")
      .then((mod) => (mod.default ?? mod) as unknown as SharpModule)
      .catch((err) => {
        logger.warn({ err }, "sharp not available; PDF images will not be downscaled");
        return null;
      });
  }
  return sharpModulePromise;
}

export async function renderPdfFromHtml(
  html: string,
  errorContext: string,
  pdfOptions?: PdfOptions
): Promise<Buffer> {
  // Serialize PDF generation — see acquirePdfLock() comment.
  const queuedAt = Date.now();
  const releaseLock = await acquirePdfLock();
  const diagnostics: PdfRenderDiagnostics = {
    context: errorContext,
    startedAt: new Date().toISOString(),
    queuedMs: Date.now() - queuedAt,
    ok: false,
    reason: null,
    steps: [],
    stuckAt: null,
    imagesNotLoaded: null,
  };
  currentRender = diagnostics;

  try {
    const pdf = await Promise.race([
      renderPdfFromHtmlImpl(html, errorContext, pdfOptions),
      new Promise<Buffer>((_, reject) =>
        setTimeout(
          () => reject(new Error(`PDF render exceeded ${PDF_TOTAL_TIMEOUT_MS}ms total budget`)),
          PDF_TOTAL_TIMEOUT_MS,
        ),
      ),
    ]);
    diagnostics.ok = true;
    diagnostics.stuckAt = null;
    return pdf;
  } catch (err) {
    diagnostics.reason = describePdfFailure(err);
    logger.error({ diagnostics }, "PDF render failed");
    throw err;
  } finally {
    lastRender = diagnostics;
    if (currentRender === diagnostics) currentRender = null;
    releaseLock();
  }
}

const PDF_LAUNCH_TIMEOUT_MS = Number(process.env.PDF_LAUNCH_TIMEOUT_MS ?? 20_000);
/**
 * One render attempt's limit. A sandboxed Chromium that cannot run can hang
 * instead of failing; without this the first attempt used the whole budget
 * and the retry without the sandbox never ran ("rendering timed out").
 */
const PDF_ATTEMPT_TIMEOUT_MS = Number(process.env.PDF_ATTEMPT_TIMEOUT_MS ?? 40_000);
const IN_CONTAINER = runningInContainer((path) => { try { return existsSync(path); } catch { return false; } });

type PdfBrowser = Awaited<ReturnType<typeof import("playwright")["chromium"]["launch"]>>;


async function launchPdfBrowser(chromiumSandbox: boolean): Promise<PdfBrowser> {
  const { chromium } = await import("playwright");
  try {
    return await chromium.launch({ chromiumSandbox, timeout: PDF_LAUNCH_TIMEOUT_MS });
  } catch (bundledError) {
    // The bundled browser is the supported one; an installed Edge or Chrome is
    // a last resort for machines without it.
    const fallback = await chromium
      .launch({ channel: "msedge", chromiumSandbox, timeout: PDF_LAUNCH_TIMEOUT_MS })
      .catch(() => chromium.launch({ channel: "chrome", chromiumSandbox, timeout: PDF_LAUNCH_TIMEOUT_MS }))
      .catch(() => null);
    if (fallback) return fallback;
    throw bundledError;
  }
}

/**
 * Chromium's sandbox stays on unless the process runs as root or
 * PDF_CHROMIUM_SANDBOX=off (lib/reports/pdf-request-policy.ts). A standard
 * Docker container cannot run it (no user namespaces). Depending on the
 * build, Chromium then refuses to start, hangs, or starts and crashes when it
 * opens the page (2026-12-19: production PDFs failed this way after the image
 * moved to a non-root user). So any failure of a sandboxed attempt, not only
 * a failed start, is retried once without the sandbox and remembered for this
 * process; PDF_CHROMIUM_SANDBOX=on makes that failure final instead.
 */
async function renderPdfFromHtmlImpl(
  html: string,
  errorContext: string,
  pdfOptions?: PdfOptions
): Promise<Buffer> {
  const sandboxed = useChromiumSandbox(process.env, process.getuid?.() ?? null, IN_CONTAINER) && !sandboxUnavailable;
  try {
    return await renderOnce(html, errorContext, sandboxed, pdfOptions);
  } catch (err) {
    if (!sandboxed || chromiumSandboxRequired()) throw err;
    sandboxUnavailable = true;
    logger.warn(
      { reason: describePdfFailure(err), context: errorContext },
      "Sandboxed Chromium failed; PDFs render without the sandbox from now on (set PDF_CHROMIUM_SANDBOX=on to refuse instead)",
    );
    return renderOnce(html, errorContext, false, pdfOptions);
  }
}

/** Run one attempt, closing its browser and failing if it takes too long. */
async function renderOnce(
  html: string,
  errorContext: string,
  chromiumSandbox: boolean,
  pdfOptions?: PdfOptions
): Promise<Buffer> {
  let launched: PdfBrowser | null = null;
  let expired = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      expired = true;
      // Closing the browser makes the stuck step fail instead of hanging on.
      void launched?.close().catch(() => {});
      reject(new Error(`PDF render attempt ${chromiumSandbox ? "with" : "without"} the Chromium sandbox took over ${Math.round(PDF_ATTEMPT_TIMEOUT_MS / 1000)} seconds`));
    }, PDF_ATTEMPT_TIMEOUT_MS);
  });
  try {
    return await Promise.race([
      renderWithBrowser(html, errorContext, chromiumSandbox, pdfOptions, (browser) => {
        launched = browser;
        // A browser that starts after the limit is closed straight away.
        if (expired) void browser.close().catch(() => {});
      }),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function renderWithBrowser(
  html: string,
  errorContext: string,
  chromiumSandbox: boolean,
  pdfOptions: PdfOptions | undefined,
  onLaunched: (browser: PdfBrowser) => void,
): Promise<Buffer> {
  const stepStart = Date.now();
  const diag = currentRender;
  const step = async <T,>(name: string, run: () => Promise<T>): Promise<T> => {
    beginStep(diag, `${name}${chromiumSandbox ? " (sandbox)" : ""}`);
    const value = await run();
    markStep(diag, name, chromiumSandbox, stepStart);
    return value;
  };
  // Aborted once the image wait ends: downloads still running are dropped
  // instead of holding the render.
  const imageDownloads = new AbortController();
  const browser = await step("launch", () => launchPdfBrowser(chromiumSandbox));
  onLaunched(browser);

  const sharp = await loadSharp();
  let context: BrowserContext | null = null;
  let page: Page | null = null;

  try {
    // The templates need no scripts (the image wait below runs through
    // Playwright, which works with page scripts off). Service workers and
    // downloads are off too.
    context = await step("context", () => browser.newContext({ javaScriptEnabled: false, serviceWorkers: "block", acceptDownloads: false }));
    const ownHosts = pdfOwnAssetHosts();

    // Every request passes the policy first: no file:, no navigation, no
    // fetch/XHR, and http(s) only for images, fonts, styles and media on a
    // public address or this deployment's own asset hosts.
    await context.route("**/*", async (route) => {
      const request = route.request();
      const url = request.url();
      const decision = await decidePdfRequest(url, request.resourceType(), { isNavigation: request.isNavigationRequest() && url !== "about:blank", ownHosts });
      if (!decision.allow) {
        logger.warn({ reason: decision.reason, resourceType: request.resourceType(), context: errorContext }, "PDF render blocked a request");
        return route.abort("blockedbyclient");
      }
      if (!sharp || request.resourceType() !== "image" || url.startsWith("data:") || url.startsWith("blob:")) {
        return route.continue();
      }
      // Resize images on the wire before they're embedded in the PDF.
      // Without this, full-resolution cleaner photos (5-10 MB each) are
      // rasterised into the PDF at original dimensions, producing 1+ GB files.
      if (imageDownloads.signal.aborted) return route.abort("timedout");
      try {
        const response = await fetchBodyWithTimeout(url, PDF_FETCH_TIMEOUT_MS, imageDownloads.signal);
        if (!response.ok) return route.continue();
        const original = response.body;
        const pipeline = sharp(original, { failOn: "none" })
          .rotate()
          .resize(PDF_IMAGE_MAX_DIMENSION, PDF_IMAGE_MAX_DIMENSION, {
            fit: "inside",
            withoutEnlargement: true,
          });

        // JPEG HAS NO ALPHA CHANNEL. Encoding a transparent PNG to JPEG makes
        // sharp flatten it onto its default background — black. That is what
        // put the QA inspector's signature (transparent PNG, near-black ink)
        // on a black rectangle, and what turned every annotation overlay into
        // a solid black tile covering the photo it was meant to mark up.
        //
        // So: keep transparency as PNG, and only take the JPEG size win on
        // images that were opaque to begin with (the photos this interceptor
        // exists for). Compositing at save time means overlays rarely reach
        // here any more, but a stray transparent image must never be able to
        // silently black out a report again.
        const meta = await sharp(original, { failOn: "none" }).metadata().catch(() => null);
        if (meta?.hasAlpha) {
          const png = await pipeline.png({ compressionLevel: 9 }).toBuffer();
          return route.fulfill({ status: 200, contentType: "image/png", body: png });
        }

        const resized = await pipeline.jpeg({ quality: PDF_IMAGE_QUALITY }).toBuffer();
        return route.fulfill({
          status: 200,
          contentType: "image/jpeg",
          body: resized,
        });
      } catch (err) {
        // A download that timed out is not retried by Chromium: that would
        // start the same slow transfer again with no limit.
        if (imageDownloads.signal.aborted || (err instanceof Error && err.name === "AbortError")) {
          logger.warn({ context: errorContext }, "PDF image download took too long; left out");
          return route.abort("timedout").catch(() => {});
        }
        logger.warn({ err }, "PDF image resize failed; embedding original");
        return route.continue();
      }
    });

    const openContext = context;
    page = await step("open page", () => openContext.newPage());
    const openPage = page;
    beginStep(diag, "load content");
    await openPage.setContent(html, {
      waitUntil: "domcontentloaded",
      timeout: PDF_RENDER_TIMEOUT_MS,
    });
    markStep(diag, "load content", chromiumSandbox, stepStart);
    beginStep(diag, "wait for images");
    const imageWait = openPage
      .evaluate(async (timeoutMs) => {
        const images = Array.from(document.images || []);
        if (!images.length) return;
        await Promise.race([
          Promise.all(
            images.map((img) => {
              if (img.complete && img.naturalWidth > 0) return Promise.resolve();
              return new Promise<void>((resolve) => {
                const done = () => resolve();
                img.addEventListener("load", done, { once: true });
                img.addEventListener("error", done, { once: true });
              });
            })
          ),
          new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
        ]);
      },
      PDF_IMAGE_WAIT_TIMEOUT_MS)
      .catch(() => {});
    // The in-page limit alone did not hold in production (a 40 s stall), so
    // the server bounds the wait as well.
    await Promise.race([imageWait, delay(PDF_IMAGE_WAIT_TIMEOUT_MS + 2_000)]);
    await openPage.waitForLoadState("networkidle", { timeout: 1500 }).catch(() => {});
    imageDownloads.abort();
    const notLoaded = await Promise.race([
      openPage.evaluate(() => Array.from(document.images || []).filter((img) => !img.complete || img.naturalWidth === 0).length).catch(() => null),
      delay(3_000).then(() => null),
    ]);
    if (diag) diag.imagesNotLoaded = notLoaded;
    if (notLoaded) logger.warn({ context: errorContext, imagesNotLoaded: notLoaded }, "PDF printed with images that did not load");
    markStep(diag, "wait for images", chromiumSandbox, stepStart);
    const pdf = await step("print", () => openPage.pdf({
      format: "A4",
      printBackground: true,
      ...pdfOptions,
    }));
    return Buffer.from(pdf);
  } finally {
    // Always close in reverse order. Each step is independently guarded —
    // if context.close() throws (e.g. on a crashed page), we still try
    // to close the browser so Chromium doesn't linger as a zombie process.
    if (page) await page.close().catch(() => {});
    if (context) await context.close().catch(() => {});
    await browser.close().catch(() => {});
  }
}

async function loadStoredPdfFromBucket(key: string | null): Promise<Buffer | null> {
  if (!key || !hasStorageConfig || !process.env.S3_BUCKET_NAME) {
    return null;
  }

  try {
    const object = await s3
      .getObject({
        Bucket: process.env.S3_BUCKET_NAME,
        Key: key,
      })
      .promise();

    const body = object.Body;
    if (!body) return null;
    if (Buffer.isBuffer(body)) return body;
    if (body instanceof Uint8Array) return Buffer.from(body);
    if (typeof body === "string") return Buffer.from(body);
    return null;
  } catch {
    return null;
  }
}

async function loadStoredPdfFromUrl(pdfUrl: string): Promise<Buffer | null> {
  try {
    const response = await fetchBodyWithTimeout(pdfUrl, PDF_FETCH_TIMEOUT_MS);
    if (!response.ok) return null;
    return response.body;
  } catch {
    return null;
  }
}

/** Read exactly the PDF belonging to the published snapshot. Never fall back
 * from a versioned HTML-only report to an older fixed-key PDF. Legacy reports
 * with a stored pdfUrl remain compatible. */
export function storedJobReportPdfKey(report: { pdfUrl: string | null }, jobId: string): string | null {
  if (!report.pdfUrl) return null;
  try {
    const path = new URL(report.pdfUrl).pathname;
    const prefix = `/reports/${jobId}/`;
    const start = path.indexOf(prefix);
    if (start < 0) return null;
    const key = path.slice(start + 1);
    const tail = key.slice(prefix.length - 1);
    return tail === "report.pdf" || /^[a-zA-Z0-9-]+\/report\.pdf$/.test(tail) ? key : null;
  } catch { return null; }
}

export async function getJobReportPdfBuffer(
  report: { pdfUrl: string | null; htmlContent: string | null },
  jobId: string,
  options: { preferStored?: boolean } = {}
) {
  if (report.htmlContent && !options.preferStored) {
    try {
      const rendered = await renderPdfFromHtml(report.htmlContent, "job report PDF generation");
      return rendered;
    } catch (err) {
      logger.warn({ err, jobId }, "Fresh job report PDF render failed; falling back to stored PDF");
    }
  }

  const storedFromBucket = await loadStoredPdfFromBucket(storedJobReportPdfKey(report, jobId));
  if (storedFromBucket) return storedFromBucket;

  if (report.pdfUrl) {
    const storedFromUrl = await loadStoredPdfFromUrl(report.pdfUrl);
    if (storedFromUrl) return storedFromUrl;
  }

  if (!report.htmlContent) return null;
  return renderPdfFromHtml(report.htmlContent, "job report PDF generation");
}

export { describePdfFailure };
