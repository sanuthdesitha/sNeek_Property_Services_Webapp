/**
 * The screen stays on while an upload runs, so the phone does not pause the
 * page mid-upload (owner report 2026-12-08: videos failed after long waits).
 */
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ busy: false, listeners: new Set<() => void>() }));
vi.mock("@/lib/uploads/uploads-in-progress", () => ({
  uploadsInProgress: () => state.busy,
  subscribeUploadsInProgress: (listener: () => void) => { state.listeners.add(listener); return () => state.listeners.delete(listener); },
}));
import { UploadWakeLock } from "@/components/shared/upload-wake-lock";

type Lock = { released: boolean; release: ReturnType<typeof vi.fn>; addEventListener: (type: string, fn: () => void) => void; fire: () => void };
let locks: Lock[]; let request: ReturnType<typeof vi.fn>; let visibility: DocumentVisibilityState;
function makeLock(): Lock {
  let onRelease = () => undefined as void;
  const lock: Lock = { released: false, release: vi.fn(async () => { lock.released = true; onRelease(); }), addEventListener: (_t, fn) => { onRelease = fn; }, fire: () => { lock.released = true; onRelease(); } };
  return lock;
}
const setBusy = async (busy: boolean) => { state.busy = busy; await act(async () => { state.listeners.forEach(l => l()); await Promise.resolve(); }); };
beforeEach(() => {
  state.busy = false; state.listeners.clear(); locks = []; visibility = "visible";
  request = vi.fn(async () => { const lock = makeLock(); locks.push(lock); return lock; });
  Object.defineProperty(navigator, "wakeLock", { configurable: true, value: { request } });
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
});
afterEach(() => { cleanup(); delete (navigator as any).wakeLock; });

it("holds the screen on only while an upload runs", async () => {
  render(<UploadWakeLock />);
  expect(request).not.toHaveBeenCalled();
  await setBusy(true);
  expect(request).toHaveBeenCalledWith("screen");
  await setBusy(true);
  expect(request).toHaveBeenCalledTimes(1);
  await setBusy(false);
  expect(locks[0].release).toHaveBeenCalled();
});

it("asks again when the page comes back while the upload is still running", async () => {
  render(<UploadWakeLock />);
  await setBusy(true);
  locks[0].fire(); // the browser released it when the page was hidden
  visibility = "hidden";
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  expect(request).toHaveBeenCalledTimes(1);
  visibility = "visible";
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); await Promise.resolve(); });
  expect(request).toHaveBeenCalledTimes(2);
});

it("does nothing where the browser has no wake lock or refuses it", async () => {
  request.mockRejectedValueOnce(new Error("NotAllowedError"));
  render(<UploadWakeLock />);
  await setBusy(true);
  expect(request).toHaveBeenCalledTimes(1);
  delete (navigator as any).wakeLock;
  cleanup();
  render(<UploadWakeLock />);
  await setBusy(true);
});

it("releases the lock on unmount", async () => {
  const view = render(<UploadWakeLock />);
  await setBusy(true);
  view.unmount();
  expect(locks[0].release).toHaveBeenCalled();
});
