"use client";

/**
 * Previews of the app's own PDFs and report pages inside a frame (2026-12-19).
 *
 * Every response carries `X-Frame-Options: DENY` and `frame-ancestors 'none'`,
 * so a frame pointed straight at `/api/...` shows "refused to connect" (the
 * invoice send preview did). The file is fetched instead:
 *   - a PDF becomes a `blob:` URL (allowed by `frame-src blob:`);
 *   - an HTML report becomes `srcDoc` for a frame with `sandbox=""`, so its
 *     scripts cannot run and it gets no access to this origin.
 * A failed fetch keeps the server's reason (e.g. "The PDF could not be created.
 * Reason: …") so the screen can say it instead of showing a blank frame.
 */
import * as React from "react";

export type FramedPreview =
  | { state: "idle" }
  | { state: "loading" }
  | { state: "failed"; message: string }
  | { state: "ready"; kind: "pdf"; url: string }
  | { state: "ready"; kind: "html"; html: string };

type PreviewKind = "pdf" | "html";

async function failureMessage(res: Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
  if (body && typeof body.error === "string" && body.error.trim()) return body.error;
  return `The preview could not be loaded (HTTP ${res.status}).`;
}

/**
 * Fetch `href` (null = nothing to show) as `kind`. A new href or `retry()`
 * cancels the older read; a late answer for an older href is ignored, and the
 * blob URL is released when it is replaced or the screen closes.
 */
export function useFramedPreview(href: string | null, kind: PreviewKind): { preview: FramedPreview; retry: () => void } {
  const [preview, setPreview] = React.useState<FramedPreview>({ state: "idle" });
  const [attempt, setAttempt] = React.useState(0);

  React.useEffect(() => {
    if (!href) {
      setPreview({ state: "idle" });
      return;
    }
    const controller = new AbortController();
    let objectUrl: string | null = null;
    setPreview({ state: "loading" });
    (async () => {
      try {
        const res = await fetch(href, { cache: "no-store", signal: controller.signal });
        if (controller.signal.aborted) return;
        if (!res.ok) {
          const message = await failureMessage(res);
          if (!controller.signal.aborted) setPreview({ state: "failed", message });
          return;
        }
        if (kind === "pdf") {
          const blob = await res.blob();
          if (controller.signal.aborted) return;
          if (!blob.type.includes("pdf") || blob.size === 0) {
            setPreview({ state: "failed", message: "The server did not return a PDF." });
            return;
          }
          objectUrl = URL.createObjectURL(blob);
          setPreview({ state: "ready", kind: "pdf", url: objectUrl });
        } else {
          const html = await res.text();
          if (controller.signal.aborted) return;
          setPreview({ state: "ready", kind: "html", html });
        }
      } catch {
        if (controller.signal.aborted) return;
        setPreview({ state: "failed", message: "The preview could not be loaded. Check the connection." });
      }
    })();
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [href, kind, attempt]);

  return { preview, retry: () => setAttempt((value) => value + 1) };
}
