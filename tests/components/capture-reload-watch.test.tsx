/** A page the phone closed while the camera was open is noticed, explained and reported once. */
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock("@/hooks/use-toast", () => ({ toast: m.toast }));
import { CAPTURE_MARKER_KEY, CaptureReloadWatch, captureReloadMessage } from "@/components/shared/capture-reload-watch";

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => { window.sessionStorage.clear(); m.toast.mockReset(); fetchMock = vi.fn(async () => new Response("{}")); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

/** Lets the deferred notice (one task after mount) run before asserting it did not. */
async function settle() {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
}

function cameraInput() {
  const input = document.createElement("input"); input.type = "file"; input.accept = "image/*"; input.setAttribute("capture", "environment");
  document.body.appendChild(input); return input;
}

it("marks the tab when the camera opens and clears it when the page comes back", () => {
  render(<CaptureReloadWatch />);
  const input = cameraInput();
  act(() => input.click());
  expect(JSON.parse(window.sessionStorage.getItem(CAPTURE_MARKER_KEY) ?? "{}")).toMatchObject({ camera: true, accept: "image/*" });
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  act(() => { document.dispatchEvent(new Event("visibilitychange")); });
  expect(window.sessionStorage.getItem(CAPTURE_MARKER_KEY)).toBeNull();
  input.remove();
});

it("clears the mark when a file arrives or the picker is cancelled", () => {
  render(<CaptureReloadWatch />);
  const input = cameraInput();
  act(() => input.click());
  act(() => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(window.sessionStorage.getItem(CAPTURE_MARKER_KEY)).toBeNull();
  act(() => input.click());
  act(() => { input.dispatchEvent(new Event("cancel", { bubbles: true })); });
  expect(window.sessionStorage.getItem(CAPTURE_MARKER_KEY)).toBeNull();
  input.remove();
});

it("on a fresh load with a recent mark: tells the cleaner, reports it once, and clears it", async () => {
  window.sessionStorage.setItem(CAPTURE_MARKER_KEY, JSON.stringify({ at: Date.now() - 40_000, camera: true, accept: "image/*", path: "/v2/cleaner/jobs/job-9" }));
  render(<CaptureReloadWatch />);
  await waitFor(() => expect(m.toast).toHaveBeenCalledOnce());
  expect(m.toast.mock.calls[0][0].description).toMatch(/closed this page while the camera was open/);
  expect(fetchMock).toHaveBeenCalledOnce();
  const body = JSON.parse(fetchMock.mock.calls[0][1].body);
  expect(body).toMatchObject({ reason: "PAGE_CLOSED_WHILE_CAMERA_OPEN", jobId: "job-9" });
  expect(body.context.secondsAway).toBeGreaterThanOrEqual(40);
  expect(window.sessionStorage.getItem(CAPTURE_MARKER_KEY)).toBeNull();
  cleanup();
  render(<CaptureReloadWatch />);
  await settle();
  expect(m.toast).toHaveBeenCalledOnce();
});

it("ignores a stale mark and an ordinary load", async () => {
  render(<CaptureReloadWatch />);
  await settle();
  expect(m.toast).not.toHaveBeenCalled();
  cleanup();
  window.sessionStorage.setItem(CAPTURE_MARKER_KEY, JSON.stringify({ at: Date.now() - 3 * 3600_000, camera: true, accept: "image/*", path: "/x" }));
  render(<CaptureReloadWatch />);
  await settle();
  expect(m.toast).not.toHaveBeenCalled();
  expect(fetchMock).not.toHaveBeenCalled();
});

it("words photo, video and picker cases plainly", () => {
  expect(captureReloadMessage({ camera: true, accept: "video/*" })).toMatch(/that video did not arrive.*Choose video/);
  expect(captureReloadMessage({ camera: true, accept: "image/*" })).toMatch(/that photo did not arrive.*Choose image/);
  expect(captureReloadMessage({ camera: false, accept: "image/*" })).toMatch(/while you were choosing a file/);
});
