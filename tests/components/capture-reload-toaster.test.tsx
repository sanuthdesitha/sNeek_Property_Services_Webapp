/**
 * The reload notice must reach the real Toaster. In app/providers.tsx the
 * Toaster is a later sibling: a toast raised synchronously in the watcher's
 * mount effect was dropped (found in the built app, 2026-12-07).
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CAPTURE_MARKER_KEY, CaptureReloadWatch } from "@/components/shared/capture-reload-watch";
import { Toaster } from "@/components/ui/toaster";

beforeEach(() => {
  window.sessionStorage.clear();
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}")));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("shows the notice when the Toaster is mounted after the watcher, as in the providers", async () => {
  window.sessionStorage.setItem(
    CAPTURE_MARKER_KEY,
    JSON.stringify({ at: Date.now() - 30_000, camera: true, accept: "image/*", path: "/v2/cleaner/jobs/job-1" }),
  );
  render(<><CaptureReloadWatch /><Toaster /></>);
  expect(await screen.findByText("The page was reloaded")).toBeInTheDocument();
  expect(screen.getByText(/closed this page while the camera was open/)).toBeInTheDocument();
});
