import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, render, waitFor } from "@testing-library/react";
const m = vi.hoisted(() => ({ rows: new Map<string, any>(), process: vi.fn() }));
vi.mock("@/lib/cleaner/evidence-store", () => ({
  getEvidence: async (id: string) => m.rows.get(id), listEvidence: async () => Array.from(m.rows.values()),
  putEvidence: async (row: any) => { m.rows.set(row.id, row); window.dispatchEvent(new Event("cleaner-evidence-changed")); },
  sameEvidenceScope: (a: any, b: any) => a.jobId === b.jobId && a.draftIdentity === b.draftIdentity && a.templateId === b.templateId && a.formRevision === b.formRevision,
  isEvidenceVolatile: () => false,
  isTooLargeForDeviceCopy: () => false,
}));
vi.mock("@/lib/cleaner/evidence-client", () => ({ processEvidence: m.process, cancelPendingEvidence: vi.fn() }));
vi.mock("@/lib/uploads/capture-advice", () => ({ deviceStorageAdvice: async () => [], inspectImageCapture: async () => [] }));
import { useJobUploadRecovery } from "@/components/v2/cleaner/use-job-upload-recovery";
import { announceEvidenceAttached } from "@/lib/cleaner/evidence-attached";
import { markCaptureActive } from "@/lib/cleaner/evidence-volatile";
import { getFailedUploadsSnapshot, resetFailedUploadsForTests, retryAllFailedUploads } from "@/lib/uploads/failed-uploads";
import type { EvidenceDestination } from "@/lib/cleaner/evidence-destination";

const scope = { jobId: "job", draftIdentity: "identity", templateId: "template", formRevision: "revision" };
function record(id: string, patch: Record<string, unknown> = {}) {
  return { ...scope, id, fieldId: "kitchen", filename: `${id}.jpg`, mime: "image/jpeg", blob: new Blob(["bytes"], { type: "image/jpeg" }),
    createdAt: 1, folder: `forms/job/${id}`, source: "gallery", stamp: null, status: "uploading", error: "Network dropped during upload", errorKind: "network", ...patch };
}
const labels = (destination: EvidenceDestination) => destination.type === "formField" ? (destination.fieldId === "kitchen" ? "Kitchen bench" : "Bathroom mirror") : destination.type === "jobTask" ? "Charge the Ring" : null;

function Harness({ scopeValue = scope as typeof scope | null, locked = false, onAttached = vi.fn() }) {
  useJobUploadRecovery({ scope: scopeValue, locked, labelFor: labels, onAttached });
  return null;
}

beforeEach(() => {
  resetFailedUploadsForTests(); m.rows.clear(); vi.clearAllMocks();
  Object.defineProperty(navigator, "locks", { configurable: true, value: { request: async (_: string, a: any, b?: any) => (typeof a === "function" ? a : b)({}) } });
});
afterEach(() => resetFailedUploadsForTests());

it("lists this job's unfinished captures once, by question, and skips work still running", async () => {
  m.rows.set("a", record("a"));
  m.rows.set("b", record("b", { fieldId: "task", destination: { type: "jobTask", taskId: "t1" }, error: undefined, errorKind: undefined, status: "preparing" }));
  m.rows.set("done", record("done", { status: "attached" }));
  m.rows.set("other", record("other", { jobId: "other-job" }));
  m.rows.set("old-form", record("old-form", { formRevision: "older" }));
  m.rows.set("busy", record("busy"));
  const release = markCaptureActive("busy");
  render(<Harness />);
  await waitFor(() => expect(getFailedUploadsSnapshot().entries).toHaveLength(2));
  const entries = getFailedUploadsSnapshot().entries;
  expect(entries.map(item => [item.name, item.where, item.kind])).toEqual([["a.jpg", "Kitchen bench", "network"], ["b.jpg", "Charge the Ring", "cancelled"]]);
  release();
  await waitFor(() => expect(getFailedUploadsSnapshot().entries).toHaveLength(3));
});

it("Retry all retries files from different questions and tasks together, once each, from the saved originals", async () => {
  m.rows.set("a", record("a"));
  m.rows.set("b", record("b", { fieldId: "mirror" }));
  m.rows.set("c", record("c", { fieldId: "task", destination: { type: "jobTask", taskId: "t1" } }));
  m.process.mockImplementation(async (rec: any) => {
    m.rows.set(rec.id, { ...m.rows.get(rec.id), status: "attached", receipt: { key: `k-${rec.id}`, url: `/${rec.id}`, kind: "image" } });
    return { key: `k-${rec.id}`, url: `/${rec.id}`, kind: "image" };
  });
  const onAttached = vi.fn();
  render(<Harness onAttached={onAttached} />);
  await waitFor(() => expect(getFailedUploadsSnapshot().entries).toHaveLength(3));
  await act(async () => { await retryAllFailedUploads(); });
  expect(m.process).toHaveBeenCalledTimes(3);
  expect(new Set(m.process.mock.calls.map(call => call[0].id))).toEqual(new Set(["a", "b", "c"]));
  await waitFor(() => expect(getFailedUploadsSnapshot().entries).toHaveLength(0));
  // Each receipt reaches the draft at its own destination.
  expect(onAttached.mock.calls.map(call => call[0])).toEqual(expect.arrayContaining([
    { type: "formField", fieldId: "kitchen" }, { type: "formField", fieldId: "mirror" }, { type: "jobTask", taskId: "t1" },
  ]));
});

it("keeps a file that fails again with its new reason; nothing is reported as done", async () => {
  m.rows.set("a", record("a"));
  m.process.mockRejectedValue(new Error("The form changed. Keep the evidence for review."));
  render(<Harness />);
  await waitFor(() => expect(getFailedUploadsSnapshot().entries).toHaveLength(1));
  await act(async () => { await retryAllFailedUploads(); });
  await waitFor(() => expect(getFailedUploadsSnapshot().entries[0]?.kind).toBe("needs_review"));
  expect(getFailedUploadsSnapshot().entries).toHaveLength(1);
});

it("says plainly when the original is no longer on the phone", async () => {
  m.rows.set("gone", record("gone", { blob: new Blob([]) }));
  render(<Harness />);
  await waitFor(() => expect(getFailedUploadsSnapshot().entries).toHaveLength(1));
  await act(async () => { await retryAllFailedUploads(); });
  expect(getFailedUploadsSnapshot().entries[0]).toMatchObject({ kind: "file_gone", retryable: false });
  expect(m.process).not.toHaveBeenCalled();
});

it("ignores receipts for another job and clears the list when the job closes or is submitted", async () => {
  m.rows.set("a", record("a"));
  const onAttached = vi.fn();
  const view = render(<Harness onAttached={onAttached} />);
  await waitFor(() => expect(getFailedUploadsSnapshot().entries).toHaveLength(1));
  announceEvidenceAttached({ scope: { ...scope, jobId: "other-job" }, destination: { type: "bulkPool" }, receipt: { key: "x", url: "/x", kind: "image" } });
  expect(onAttached).not.toHaveBeenCalled();
  announceEvidenceAttached({ scope, destination: { type: "bulkPool" }, receipt: { key: "y", url: "/y", kind: "image" } });
  expect(onAttached).toHaveBeenCalledWith({ type: "bulkPool" }, { key: "y", url: "/y", kind: "image" });
  view.rerender(<Harness onAttached={onAttached} locked />);
  await waitFor(() => expect(getFailedUploadsSnapshot().entries).toHaveLength(0));
  view.rerender(<Harness onAttached={onAttached} />);
  await waitFor(() => expect(getFailedUploadsSnapshot().entries).toHaveLength(1));
  view.unmount();
  expect(getFailedUploadsSnapshot().entries).toHaveLength(0);
});

it("a late scan for a job the cleaner has left does not populate the new job", async () => {
  let release!: (rows: any[]) => void;
  const store = await import("@/lib/cleaner/evidence-store");
  const slow = vi.spyOn(store, "listEvidence").mockImplementationOnce(() => new Promise(resolve => { release = resolve as any; }));
  m.rows.set("a", record("a"));
  const view = render(<Harness />);
  view.rerender(<Harness scopeValue={{ ...scope, jobId: "next-job" }} />);
  await act(async () => release([record("a")]));
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(getFailedUploadsSnapshot().entries.filter(item => item.group.endsWith(":job"))).toHaveLength(0);
  slow.mockRestore();
});

it("does not offer Retry all for a file the server refused as too large; it says why instead", async () => {
  m.rows.set("big", record("big", { error: "File too large (max 20MB)", errorKind: "too_large" }));
  m.rows.set("net", record("net"));
  render(<Harness />);
  await waitFor(() => expect(getFailedUploadsSnapshot().entries).toHaveLength(2));
  const byId = new Map(getFailedUploadsSnapshot().entries.map(item => [item.id, item]));
  expect(byId.get("big")).toMatchObject({ kind: "too_large", retryable: false });
  expect(byId.get("net")).toMatchObject({ kind: "network", retryable: true });
  m.process.mockResolvedValue({ key: "k", url: "/k", kind: "image" });
  await act(async () => { await retryAllFailedUploads(); });
  expect(m.process.mock.calls.map(call => call[0].id)).toEqual(["net"]);
});

it("offers to save the original only for a camera shot that never reached device storage", async () => {
  const { retainVolatileEvidence, releaseVolatileEvidence } = await import("@/lib/cleaner/evidence-volatile");
  retainVolatileEvidence(record("cam", { source: "camera", status: "preparing" }) as any);
  retainVolatileEvidence(record("pick", { source: "gallery", status: "preparing" }) as any);
  m.rows.set("saved", record("saved", { source: "camera" }));
  render(<Harness />);
  await waitFor(() => expect(getFailedUploadsSnapshot().entries).toHaveLength(3));
  const byId = new Map(getFailedUploadsSnapshot().entries.map(item => [item.id, item]));
  expect(byId.get("cam")?.original).toBeInstanceOf(File);
  expect(byId.get("cam")?.kind).toBe("not_saved");
  // A gallery pick is still in the phone's photos; a device-saved capture is on the phone.
  expect(byId.get("pick")?.original).toBeUndefined();
  expect(byId.get("saved")?.original).toBeUndefined();
  releaseVolatileEvidence("cam"); releaseVolatileEvidence("pick");
});
