import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ usePathname: () => "/v2/cleaner/jobs/job" }));
import { GlobalRequestProgress } from "@/components/shared/global-request-progress";
import { reportFailedUploads, resetFailedUploadsForTests, type FailedUploadEntry } from "@/lib/uploads/failed-uploads";

beforeEach(() => resetFailedUploadsForTests());
afterEach(() => { cleanup(); resetFailedUploadsForTests(); });

function entry(id: string, patch: Partial<FailedUploadEntry> = {}): FailedUploadEntry {
  return { id, group: "job", name: `${id}.jpg`, where: "Kitchen bench", kind: "network", retryable: true, message: "dropped", retry: vi.fn(async () => ({ ok: true as const })), ...patch };
}

it("shows one compact line with a single Retry all and a collapsed, capped list of files by question", () => {
  render(<GlobalRequestProgress />);
  act(() => reportFailedUploads([entry("a"), entry("b", { where: "Charge the Ring" }), entry("c")]));
  const region = screen.getByRole("region", { name: "Uploads that did not finish" });
  expect(region).toHaveTextContent("3 uploads did not finish");
  expect(within(region).getAllByRole("button", { name: "Retry all" })).toHaveLength(1);
  expect(within(region).queryByRole("button", { name: /^Retry upload/ })).toBeNull();
  const details = region.querySelector("details")!;
  expect(details).not.toHaveAttribute("open");
  expect(within(region).getByText("Show files")).toBeInTheDocument();
  expect(within(region).getByText("Charge the Ring · b.jpg")).toBeInTheDocument();
  expect(region.querySelector(".activity-bar-files")).not.toBeNull();
});

it("one tap retries every file, shows one progress line, and clears when all succeed", async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const items = [entry("a", { retry: vi.fn(async () => { await gate; return { ok: true as const }; }) }), entry("b"), entry("c")];
  render(<GlobalRequestProgress />);
  act(() => reportFailedUploads(items));
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Retry all" })); });
  expect(screen.getByRole("status")).toHaveTextContent("Retrying 3 uploads… 2 of 3");
  await act(async () => { release(); await gate; await new Promise(resolve => setTimeout(resolve, 0)); });
  items.forEach(item => expect(item.retry).toHaveBeenCalledOnce());
  expect(screen.queryByRole("region", { name: "Uploads that did not finish" })).toBeNull();
});

it("after a partial failure the same line stays with the new count and the plain reason", async () => {
  render(<GlobalRequestProgress />);
  act(() => reportFailedUploads([
    entry("a", { retry: vi.fn(async () => ({ ok: false as const, kind: "too_large" as const, retryable: false, message: "File too large" })) }),
    entry("b", { retry: vi.fn(async () => ({ ok: false as const, kind: "too_large" as const, retryable: false, message: "File too large" })) }),
    entry("c"),
  ]));
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Retry all" })); await new Promise(resolve => setTimeout(resolve, 0)); });
  const region = await screen.findByRole("region", { name: "Uploads that did not finish" });
  expect(region).toHaveTextContent("2 uploads did not finish");
  expect(region).toHaveTextContent("2 files are too large. Take them again.");
  // Nothing left that a retry could fix.
  expect(within(region).queryByRole("button", { name: "Retry all" })).toBeNull();
});

it("can be hidden, and comes back when the list changes", () => {
  render(<GlobalRequestProgress />);
  act(() => reportFailedUploads([entry("a")]));
  fireEvent.click(screen.getByRole("button", { name: "Hide until something changes" }));
  expect(screen.queryByRole("region", { name: "Uploads that did not finish" })).toBeNull();
  act(() => reportFailedUploads([entry("b")]));
  expect(screen.getByRole("region", { name: "Uploads that did not finish" })).toHaveTextContent("2 uploads did not finish");
});

it("offers one Save originals only when this page holds a camera shot's only copy", () => {
  const created: string[] = [];
  const createObjectURL = vi.fn((blob: Blob) => { created.push((blob as File).name); return `blob:${created.length}`; });
  Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() });
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  render(<GlobalRequestProgress />);
  act(() => reportFailedUploads([entry("a")]));
  expect(screen.queryByRole("button", { name: /^Save/ })).toBeNull();
  act(() => reportFailedUploads([
    entry("b", { original: new File(["x"], "b.jpg", { type: "image/jpeg" }) }),
    entry("c", { original: new File(["y"], "c.jpg", { type: "image/jpeg" }) }),
  ]));
  const region = screen.getByRole("region", { name: "Uploads that did not finish" });
  expect(region).toHaveTextContent("2 camera photos are only on this page. Save before closing.");
  expect(within(region).getAllByRole("button", { name: /^Save/ })).toHaveLength(1);
  fireEvent.click(within(region).getByRole("button", { name: "Save 2 originals" }));
  expect(created).toEqual(["b.jpg", "c.jpg"]);
  expect(click).toHaveBeenCalledTimes(2);
  click.mockRestore();
});

it("does not repeat the batch-end upload alert next to the failed-upload line", async () => {
  const { publishActivityBatch, endActivityBatch } = await import("@/lib/client/activity-batches");
  vi.useFakeTimers();
  try {
    render(<GlobalRequestProgress />);
    act(() => { publishActivityBatch({ id: "cap", total: 3, done: 0, failed: 0, inFlight: [] }); });
    act(() => { vi.advanceTimersByTime(700); });
    act(() => { endActivityBatch("cap", { done: 0, failed: 3 }); publishActivityBatch({ id: "noop", total: 0, done: 0, failed: 0, inFlight: [] }); endActivityBatch("noop", { done: 0, failed: 0 }); });
    // Within the hold the generic alert is not shown while the job lists its failures.
    act(() => { vi.advanceTimersByTime(300); });
    expect(screen.queryByText(/Check the details and retry/)).toBeNull();
    act(() => reportFailedUploads([entry("a"), entry("b"), entry("c")]));
    act(() => { vi.advanceTimersByTime(2000); });
    expect(screen.queryByText(/Check the details and retry/)).toBeNull();
    expect(screen.getByRole("region", { name: "Uploads that did not finish" })).toHaveTextContent("3 uploads did not finish");
  } finally {
    vi.useRealTimers();
  }
});

it("lists the actual reason under each file, not only its category (2026-12-21)", () => {
  render(<GlobalRequestProgress />);
  act(() => reportFailedUploads([entry("a", { kind: "server_setup", retryable: true, message: "Photo storage refused the server's keys, so nothing can upload. Your file is kept on this phone. Tell the office." })]));
  const region = screen.getByRole("region", { name: "Uploads that did not finish" });
  expect(within(region).getByText("Server needs fixing — tell the office")).toBeInTheDocument();
  expect(within(region).getByText(/refused the server's keys/)).toBeInTheDocument();
});
