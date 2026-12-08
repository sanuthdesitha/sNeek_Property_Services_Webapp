"use client";
/**
 * Keeps the phone screen on while an upload runs.
 *
 * When the screen turns off, mobile browsers pause the page: parts stop
 * moving, and after a minute the upload is treated as stalled and fails. A
 * long video was exactly the upload most likely to outlast the screen timeout
 * (owner report, 2026-12-08: videos took more than 15 minutes and failed).
 *
 * The browser releases the lock itself when the page is hidden; it is asked
 * for again when the page is visible and an upload is still running. Browsers
 * without the Screen Wake Lock API are left as they are.
 */
import { useEffect } from "react";
import { subscribeUploadsInProgress, uploadsInProgress } from "@/lib/uploads/uploads-in-progress";

type WakeLockHandle = { released: boolean; release: () => Promise<void>; addEventListener: (type: "release", listener: () => void) => void };
type WakeLockApi = { request: (type: "screen") => Promise<WakeLockHandle> };

function wakeLockApi(): WakeLockApi | null {
  if (typeof navigator === "undefined") return null;
  const api = (navigator as Navigator & { wakeLock?: WakeLockApi }).wakeLock;
  return api && typeof api.request === "function" ? api : null;
}

export function UploadWakeLock() {
  useEffect(() => {
    const api = wakeLockApi();
    if (!api) return;
    let lock: WakeLockHandle | null = null;
    let requesting = false;
    let stopped = false;

    const release = () => {
      const held = lock;
      lock = null;
      if (held && !held.released) void held.release().catch(() => undefined);
    };

    const sync = () => {
      if (stopped) return;
      const wanted = uploadsInProgress() && document.visibilityState === "visible";
      if (!wanted) { release(); return; }
      if ((lock && !lock.released) || requesting) return;
      requesting = true;
      api.request("screen")
        .then((granted) => {
          requesting = false;
          if (stopped || !uploadsInProgress()) { void granted.release().catch(() => undefined); return; }
          lock = granted;
          granted.addEventListener("release", () => { if (lock === granted) lock = null; });
        })
        // Refused (battery saver, not visible, not allowed): uploads carry on as before.
        .catch(() => { requesting = false; });
    };

    const unsubscribe = subscribeUploadsInProgress(sync);
    document.addEventListener("visibilitychange", sync);
    sync();
    return () => {
      stopped = true;
      unsubscribe();
      document.removeEventListener("visibilitychange", sync);
      release();
    };
  }, []);
  return null;
}
