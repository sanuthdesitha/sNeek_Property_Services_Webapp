"use client";

/**
 * Shows a `useFramedPreview` result: loading, the reason it failed with Try
 * again and Open in a new tab, or the document. HTML is shown with
 * `sandbox=""` (no scripts, no access to this origin).
 */
import type { FramedPreview } from "@/hooks/use-framed-preview";

export function FramedPreviewFrame({ preview, title, href, onRetry, className }: { preview: FramedPreview; title: string; href: string | null; onRetry: () => void; className: string }) {
  if (preview.state === "ready") {
    return preview.kind === "pdf"
      ? <iframe title={title} src={preview.url} className={className} />
      : <iframe title={title} srcDoc={preview.html} sandbox="" className={`${className} bg-white`} />;
  }
  if (preview.state === "failed") {
    return (
      <div role="alert" className={`${className} flex flex-col items-center justify-center gap-3 p-4 text-center text-[0.875rem]`}>
        <p className="max-w-md text-[hsl(var(--e-danger,0_70%_45%))]">{preview.message}</p>
        <div className="flex flex-wrap justify-center gap-2">
          <button type="button" onClick={onRetry} className="min-h-11 rounded-[var(--e-radius,8px)] border border-[hsl(var(--e-border,0_0%_80%))] px-4 font-[600]">Try again</button>
          {href ? <a href={href} target="_blank" rel="noopener" className="inline-flex min-h-11 items-center px-4 font-[600] underline underline-offset-2">Open in a new tab</a> : null}
        </div>
      </div>
    );
  }
  return <p role="status" className={`${className} flex items-center justify-center text-[0.875rem] text-[hsl(var(--e-text-secondary,0_0%_40%))]`}>{preview.state === "loading" ? "Preparing the preview…" : ""}</p>;
}
