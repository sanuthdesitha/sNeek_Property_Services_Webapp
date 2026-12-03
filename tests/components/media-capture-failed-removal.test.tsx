import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
const m = vi.hoisted(() => ({ rows: new Map<string, any>(), list: vi.fn(), cancel: vi.fn(), process: vi.fn(), volatile: vi.fn() }));
vi.mock("@/lib/cleaner/evidence-store", () => ({ getEvidence: async (id: string) => m.rows.get(id), listEvidence: m.list, putEvidence: async (row: any) => { m.rows.set(row.id, row); }, sameEvidenceScope: (a: any, b: any) => a.jobId === b.jobId && a.draftIdentity === b.draftIdentity && a.formRevision === b.formRevision, isEvidenceVolatile: m.volatile, isTooLargeForDeviceCopy: () => false }));
vi.mock("@/lib/cleaner/evidence-client", () => ({ processEvidence: m.process, cancelPendingEvidence: m.cancel }));
vi.mock("@/lib/uploads/capture-advice", () => ({ deviceStorageAdvice: async () => [], inspectImageCapture: async () => [] }));
import { MediaCapture } from "@/components/v2/cleaner/media-capture";
import { EvidenceContext } from "@/components/v2/cleaner/evidence-context";
import { getActiveEvidenceUploadCount } from "@/lib/cleaner/evidence-volatile";
import { EVIDENCE_ATTACHED_EVENT } from "@/lib/cleaner/evidence-attached";
import { getFailedUploadsSnapshot, resetFailedUploadsForTests, retryAllFailedUploads } from "@/lib/uploads/failed-uploads";
import { UploadHttpError } from "@/lib/uploads/upload-errors";

const scope = { jobId: "job", draftIdentity: "identity", templateId: "template", formRevision: "revision" };
const file = new File(["original-video"], "failed.mp4", { type: "video/mp4" });
beforeEach(() => {
  vi.clearAllMocks(); m.rows.clear(); resetFailedUploadsForTests();
  m.list.mockImplementation(async () => Array.from(m.rows.values()));
  m.volatile.mockReturnValue(false);
  // A refusal that a retry cannot fix on its own: no automatic retry.
  m.process.mockRejectedValue(new Error("The form changed. Keep the evidence for review."));
});
afterEach(() => { vi.useRealTimers(); });
function view(disabled = false, onChange = vi.fn(), value: any[] = []) {
  return <EvidenceContext.Provider value={scope}><MediaCapture value={value} onChange={onChange} evidenceFieldId="video" mode="video" disabled={disabled} /></EvidenceContext.Provider>;
}
function pick(container: HTMLElement, files: File[] = [file]) {
  fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files } });
}

it("lists nothing per file in the field: no Retry upload, reason list or Save original buttons", async () => {
  const { container } = render(view());
  pick(container);
  await waitFor(() => expect(m.process).toHaveBeenCalledOnce());
  await waitFor(() => expect(getActiveEvidenceUploadCount(scope)).toBe(0));
  expect(screen.queryByText(/Retry upload/)).toBeNull();
  expect(screen.queryByText("Why upload failed")).toBeNull();
  expect(screen.queryByText(/Save original/)).toBeNull();
  expect(screen.queryByText(/did not upload/)).toBeNull();
  expect(screen.queryByRole("button", { name: /Remove failed upload/ })).toBeNull();
  // The original stays on the device for the job-wide Retry all.
  expect(Array.from(m.rows.values())[0].blob).toBe(file);
  expect(m.cancel).not.toHaveBeenCalled();
});

it("retries a passing network failure automatically, without asking the cleaner", async () => {
  vi.useFakeTimers();
  const change = vi.fn();
  m.process
    .mockRejectedValueOnce(new TypeError("Failed to fetch"))
    .mockRejectedValueOnce(new UploadHttpError(503, "Server busy"))
    .mockResolvedValue({ key: "saved", url: "/saved.mp4", kind: "video" });
  const { container } = render(view(false, change));
  pick(container);
  await act(async () => { await vi.runAllTimersAsync(); });
  expect(m.process).toHaveBeenCalledTimes(3);
  expect(change).toHaveBeenCalledWith([{ key: "saved", url: "/saved.mp4", kind: "video" }]);
});

it("does not retry a refusal automatically", async () => {
  const { container } = render(view());
  pick(container);
  await waitFor(() => expect(getActiveEvidenceUploadCount(scope)).toBe(0));
  expect(m.process).toHaveBeenCalledOnce();
});

it("keeps successful attachments and only starts another attempt on explicit file selection", async () => {
  const change = vi.fn(); const saved = { key: "existing", url: "/existing.mp4", kind: "video" };
  const { container } = render(view(false, change, [saved]));
  pick(container);
  await waitFor(() => expect(getActiveEvidenceUploadCount(scope)).toBe(0));
  expect(change).not.toHaveBeenCalled(); expect(m.process).toHaveBeenCalledOnce();
  m.process.mockResolvedValue({ key: "new", url: "/new.mp4", kind: "video" });
  pick(container, [new File(["new"], "new.mp4", { type: "video/mp4" })]);
  await waitFor(() => expect(change).toHaveBeenCalledWith([saved, { key: "new", url: "/new.mp4", kind: "video" }]));
  expect(m.cancel).not.toHaveBeenCalled();
});

it("keeps uploading job evidence after the field unmounts and hands the receipt to the workspace", async () => {
  let settle!: (value: any) => void;
  m.process.mockImplementation(() => new Promise(resolve => { settle = resolve; }));
  const change = vi.fn();
  const attached = vi.fn();
  window.addEventListener(EVIDENCE_ATTACHED_EVENT, attached);
  const { container, unmount } = render(view(false, change));
  pick(container);
  await waitFor(() => expect(m.process).toHaveBeenCalledOnce());
  expect(getActiveEvidenceUploadCount(scope)).toBe(1);
  expect(getActiveEvidenceUploadCount({ ...scope, draftIdentity: "another" })).toBe(0);
  // A section collapse or stage change unmounts the field.
  unmount();
  expect(getActiveEvidenceUploadCount(scope)).toBe(1);
  await act(async () => settle({ key: "saved", url: "/saved.mp4", kind: "video" }));
  await waitFor(() => expect(attached).toHaveBeenCalledOnce());
  expect((attached.mock.calls[0][0] as CustomEvent).detail).toMatchObject({
    scope, destination: { type: "formField", fieldId: "video" }, receipt: { key: "saved" },
  });
  // The unmounted field's stale onChange is not called; the workspace applies it.
  expect(change).not.toHaveBeenCalled();
  expect(getActiveEvidenceUploadCount(scope)).toBe(0);
  window.removeEventListener(EVIDENCE_ATTACHED_EVENT, attached);
});

it("keeps recent attachments received while an upload is in flight", async () => {
  let settle!: (value: any) => void; m.process.mockImplementation(() => new Promise(resolve => { settle = resolve; }));
  const change = vi.fn(); const { container, rerender } = render(view(false, change));
  pick(container); await waitFor(() => expect(m.process).toHaveBeenCalledOnce());
  const recent = { key: "recent", url: "/recent.mp4", kind: "video" }; rerender(view(false, change, [recent]));
  const uploaded = { key: "uploaded", url: "/uploaded.mp4", kind: "video" };
  await act(async () => settle(uploaded));
  expect(change).toHaveBeenLastCalledWith([recent, uploaded]);
});

it("shows temporary device storage advice and keeps upload picker disabled in read-only view", async () => {
  m.volatile.mockReturnValue(true);
  const { container, rerender } = render(view());
  pick(container);
  await screen.findByText(/Device storage is full or unavailable/);
  rerender(view(true));
  expect(container.querySelector('input[type="file"]')).toBeDisabled();
});

it("puts failures of uploads that are not job evidence in the shared list and retries the same file", async () => {
  const xhrs: any[] = [];
  class FakeXhr {
    upload: any = {}; status = 0; responseText = ""; onload: any; onerror: any; onabort: any; onloadend: any; ontimeout: any;
    open() {} getResponseHeader() { return null; } abort() { this.onabort?.(); this.onloadend?.(); }
    send(fd: FormData) { xhrs.push({ xhr: this, name: (fd.get("file") as File).name }); }
  }
  vi.stubGlobal("XMLHttpRequest", FakeXhr as any);
  const change = vi.fn();
  const { container, unmount } = render(<MediaCapture value={[]} onChange={change} mode="photo" folder="evidence" stamp={{ contextLabel: "Damage report" }} />);
  const photo = new File(["photo"], "dent.jpg", { type: "image/jpeg" });
  fireEvent.change(container.querySelectorAll('input[type="file"]')[1]!, { target: { files: [photo] } });
  await waitFor(() => expect(xhrs).toHaveLength(1));
  // 400: refused, not retried automatically.
  await act(async () => { xhrs[0].xhr.status = 400; xhrs[0].xhr.responseText = JSON.stringify({ error: "Rejected" }); xhrs[0].xhr.onload(); xhrs[0].xhr.onloadend(); });
  await waitFor(() => expect(getFailedUploadsSnapshot().entries).toHaveLength(1));
  expect(getFailedUploadsSnapshot().entries[0]).toMatchObject({ name: "dent.jpg", where: "Damage report" });
  expect(screen.queryByText(/Save original/)).toBeNull();
  const retry = retryAllFailedUploads();
  await waitFor(() => expect(xhrs).toHaveLength(2));
  expect(xhrs[1].name).toBe("dent.jpg");
  await act(async () => { xhrs[1].xhr.status = 200; xhrs[1].xhr.responseText = JSON.stringify({ key: "k", url: "/k.jpg" }); xhrs[1].xhr.onload(); xhrs[1].xhr.onloadend(); });
  await retry;
  expect(getFailedUploadsSnapshot().entries).toHaveLength(0);
  expect(change).toHaveBeenCalledWith([expect.objectContaining({ key: "k" })]);
  unmount();
  vi.unstubAllGlobals();
});

it("clears its own failures from the shared list when the control goes away", async () => {
  class FailingXhr {
    upload: any = {}; status = 415; responseText = JSON.stringify({ error: "Unsupported file type." }); onload: any; onloadend: any; onerror: any; onabort: any;
    open() {} getResponseHeader() { return null; } abort() {}
    send() { setTimeout(() => { this.onload?.(); this.onloadend?.(); }, 0); }
  }
  vi.stubGlobal("XMLHttpRequest", FailingXhr as any);
  const { container, unmount } = render(<MediaCapture value={[]} onChange={vi.fn()} mode="photo" folder="evidence" />);
  fireEvent.change(container.querySelectorAll('input[type="file"]')[1]!, { target: { files: [new File(["x"], "x.jpg", { type: "image/jpeg" })] } });
  await waitFor(() => expect(getFailedUploadsSnapshot().entries).toHaveLength(1));
  expect(getFailedUploadsSnapshot().entries[0]).toMatchObject({ kind: "unsupported_type", retryable: false });
  unmount();
  expect(getFailedUploadsSnapshot().entries).toHaveLength(0);
  vi.unstubAllGlobals();
});
