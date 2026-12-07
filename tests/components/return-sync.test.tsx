/** Returning to the tab refreshes data in place, never remounts, and waits for uploads. */
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ router: { refresh: vi.fn() }, invalidate: vi.fn(), pathname: "/v2/cleaner/jobs/job-1" }));
vi.mock("next/navigation", () => ({ useRouter: () => m.router, usePathname: () => m.pathname }));
vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({ invalidateQueries: m.invalidate }) }));
import { ReturnSync } from "@/components/shared/return-sync";
import { beginActiveEvidenceUpload } from "@/lib/cleaner/evidence-volatile";

let hidden = false;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-07T01:00:00Z") });
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  m.router.refresh.mockReset(); m.invalidate.mockReset();
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); hidden = false; });

function leaveFor(ms: number) {
  hidden = true; document.dispatchEvent(new Event("visibilitychange"));
  vi.setSystemTime(Date.now() + ms);
  hidden = false; document.dispatchEvent(new Event("visibilitychange"));
}

it("refreshes data after a real absence", () => {
  render(<ReturnSync />);
  act(() => leaveFor(60_000));
  expect(m.router.refresh).toHaveBeenCalledOnce();
  expect(m.invalidate).toHaveBeenCalledOnce();
});

it("does nothing after a short absence", () => {
  render(<ReturnSync />);
  act(() => leaveFor(10_000));
  expect(m.router.refresh).not.toHaveBeenCalled();
});

it("waits while an evidence upload is running, then refreshes once it settles", () => {
  render(<ReturnSync />);
  const finish = beginActiveEvidenceUpload({ jobId: "job-1", draftIdentity: "d" });
  act(() => leaveFor(60_000));
  expect(m.router.refresh).not.toHaveBeenCalled();
  act(() => finish());
  expect(m.router.refresh).toHaveBeenCalledOnce();
});

it("a back/forward restore refreshes in place instead of remounting the app", () => {
  const events: string[] = [];
  const listener = (event: Event) => events.push((event as CustomEvent).detail.mode);
  window.addEventListener("app:data-refresh", listener);
  render(<ReturnSync />);
  act(() => { window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true })); });
  window.removeEventListener("app:data-refresh", listener);
  expect(m.router.refresh).toHaveBeenCalledOnce();
  expect(events).toEqual(["restore"]);
});

it("a restore right after choosing a file refreshes nothing", () => {
  render(<ReturnSync />);
  const input = document.createElement("input"); input.type = "file"; document.body.appendChild(input);
  act(() => { input.click(); window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true })); });
  expect(m.router.refresh).not.toHaveBeenCalled();
  input.remove();
});

it("a camera trip that hides the tab right after the click is not an absence", () => {
  render(<ReturnSync />);
  const input = document.createElement("input"); input.type = "file"; document.body.appendChild(input);
  act(() => { input.click(); leaveFor(5 * 60_000); });
  expect(m.router.refresh).not.toHaveBeenCalled();
  input.remove();
});
