"use client";

import { useEffect } from "react";
import { toast } from "@/hooks/use-toast";

/**
 * Notices when the phone closed the page while the camera or file picker was
 * open, says so plainly, and records it so the office can see how often it
 * happens (owner report, 2026-12-07: "the website keeps refreshing and I have
 * to upload again and again").
 *
 * On phones with little free memory, Android (and sometimes iOS) closes the
 * browser tab while the camera app is in front. When the person comes back
 * the browser loads the page again from scratch, so the photo the camera
 * hands back has nowhere to go. Nothing in the page can stop the phone doing
 * that; what the page can do is not leave the cleaner guessing.
 *
 * How it knows: clicking a file input writes a marker to this tab's session
 * storage, and the marker is removed as soon as the picker returns to the same
 * page (a file arrives, the picker is cancelled, or the page becomes visible
 * again). A marker that survives to a fresh page load therefore means the old
 * page never came back.
 */
export const CAPTURE_MARKER_KEY = "sneek:capture-open";
/** Older markers are stale (a tab left for hours), not a lost photo. */
export const CAPTURE_MARKER_MAX_AGE_MS = 20 * 60_000;

export type CaptureMarker = { at: number; camera: boolean; accept: string; path: string };

function readMarker(): CaptureMarker | null {
  try {
    const raw = window.sessionStorage.getItem(CAPTURE_MARKER_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<CaptureMarker>;
    if (typeof value?.at !== "number" || typeof value.path !== "string") return null;
    return { at: value.at, camera: value.camera === true, accept: typeof value.accept === "string" ? value.accept : "", path: value.path };
  } catch {
    return null;
  }
}

function writeMarker(marker: CaptureMarker) {
  try { window.sessionStorage.setItem(CAPTURE_MARKER_KEY, JSON.stringify(marker)); } catch { /* storage blocked: nothing to report later */ }
}

function clearMarker() {
  try { window.sessionStorage.removeItem(CAPTURE_MARKER_KEY); } catch { /* ignore */ }
}

/** The message for a page the phone closed; video and photo read differently. */
export function captureReloadMessage(marker: Pick<CaptureMarker, "camera" | "accept">): string {
  const what = /video/.test(marker.accept) && !/image/.test(marker.accept) ? "video" : "photo";
  return marker.camera
    ? `Your phone closed this page while the camera was open, so that ${what} did not arrive. Take it again. If it keeps happening, close other apps, or take ${what}s with your camera app and use Choose ${what === "video" ? "video" : "image"}.`
    : `Your phone closed this page while you were choosing a file, so it did not arrive. Choose it again.`;
}

function report(marker: CaptureMarker) {
  const jobId = /\/jobs\/([^/?#]+)/.exec(marker.path)?.[1];
  const nav = performance.getEntriesByType?.("navigation")?.[0] as PerformanceNavigationTiming | undefined;
  const body = {
    filename: "",
    size: 0,
    mime: marker.accept.slice(0, 200),
    reason: marker.camera ? "PAGE_CLOSED_WHILE_CAMERA_OPEN" : "PAGE_CLOSED_WHILE_PICKER_OPEN",
    ...(jobId ? { jobId: jobId.slice(0, 100) } : {}),
    context: {
      path: marker.path.slice(0, 300),
      secondsAway: Math.round((Date.now() - marker.at) / 1000),
      wasDiscarded: (document as Document & { wasDiscarded?: boolean }).wasDiscarded === true,
      navigationType: nav?.type ?? null,
      deviceMemoryGb: (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? null,
      userAgent: navigator.userAgent.slice(0, 300),
    },
  };
  void fetch("/api/admin/system/uploads/log-failure", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    keepalive: true,
  }).catch(() => undefined);
}

export function CaptureReloadWatch() {
  useEffect(() => {
    const previous = readMarker();
    clearMarker();
    if (previous && Date.now() - previous.at <= CAPTURE_MARKER_MAX_AGE_MS) {
      // The Toaster is a later sibling in app/providers.tsx: it reads the toast
      // store during render, before this effect runs, and subscribes in its own
      // effect afterwards. A toast raised synchronously here is lost, so wait
      // one task. Not cancelled on cleanup: the marker is already cleared and
      // this notice is shown once.
      const marker = previous;
      window.setTimeout(() => {
        toast({ title: "The page was reloaded", description: captureReloadMessage(marker), variant: "destructive", duration: 30_000 });
      }, 0);
      report(previous);
    }

    function onClick(event: MouseEvent) {
      const target = event.target;
      if (!(target instanceof HTMLInputElement) || target.type !== "file" || target.disabled) return;
      writeMarker({ at: Date.now(), camera: target.hasAttribute("capture"), accept: target.accept || "", path: window.location.pathname });
    }
    function onFileSettled(event: Event) {
      const target = event.target;
      if (target instanceof HTMLInputElement && target.type === "file") clearMarker();
    }
    function onVisible() {
      if (document.visibilityState === "visible") clearMarker();
    }

    // Capture phase, like components/shared/return-sync.tsx: a <label> that
    // wraps a hidden input reaches it as a synthetic click.
    document.addEventListener("click", onClick, true);
    document.addEventListener("change", onFileSettled, true);
    document.addEventListener("cancel", onFileSettled, true);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pageshow", clearMarker);
    return () => {
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("change", onFileSettled, true);
      document.removeEventListener("cancel", onFileSettled, true);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pageshow", clearMarker);
    };
  }, []);
  return null;
}
