/**
 * Bulk photos: each file reports as it settles (2026-12-21). Owner report:
 * "it is hard to track what failed, why failed, and bulk upload doesn't have a
 * remove ... or close button". Finished photos join the pool at once, a failed
 * one keeps a tile with its reason and Remove, and Stop uploads stops the rest.
 */
import React from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { BulkPhotoAssign } from "@/components/v2/cleaner/bulk-photo-assign";
import { EvidenceContext } from "@/components/v2/cleaner/evidence-context";

const mocks = vi.hoisted(() => ({ upload: vi.fn(), cancel: vi.fn(), getEvidence: vi.fn() }));
vi.mock("@/lib/cleaner/evidence-client", () => ({ moveEvidence: vi.fn(), moveEvidenceBatch: vi.fn(), removeEvidence: vi.fn(), cancelPendingEvidence: mocks.cancel }));
vi.mock("@/lib/cleaner/evidence-store", async importOriginal => ({ ...(await importOriginal<object>()), getEvidence: mocks.getEvidence }));
vi.mock("@/components/v2/cleaner/media-capture", () => ({ prepareAndUploadFiles: mocks.upload }));

const scope = { jobId: "job", templateId: "template", formRevision: "revision", draftIdentity: "actor" };
const photo = (key: string) => ({ key, url: `/${key}.jpg`, kind: "image" as const, name: `${key}.jpg` });
const file = (name: string) => new File(["fixture"], name, { type: "image/jpeg" });

function Harness({ onClose = vi.fn() }: { onClose?: () => void }) {
  const [pool, setPool] = React.useState<ReturnType<typeof photo>[]>([]);
  const [uploads, setUploads] = React.useState({});
  return (
    <EvidenceContext.Provider value={scope}>
      <output data-testid="pool">{pool.map(item => item.key).join(",")}</output>
      <BulkPhotoAssign open onClose={onClose} pool={pool} setPool={setPool} uploads={uploads} setUploads={setUploads} fields={[]} />
    </EvidenceContext.Provider>
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.cancel.mockResolvedValue("forms/job/c2/x/two.jpg");
  mocks.getEvidence.mockImplementation(async (id: string) => ({ id, status: "captured" }));
  vi.spyOn(window, "confirm").mockReturnValue(true);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

type SettledHandler = (event: unknown) => void;

function startBatch(names: string[]) {
  let settle!: SettledHandler;
  let finish!: (value: unknown) => void;
  let signal!: AbortSignal;
  mocks.upload.mockImplementation((_files: File[], opts: { onFileSettled: SettledHandler; signal: AbortSignal }) => {
    settle = opts.onFileSettled;
    signal = opts.signal;
    return new Promise(resolve => { finish = resolve; });
  });
  fireEvent.change(screen.getByLabelText("Choose photos"), { target: { files: names.map(file) } });
  return { settle: (event: unknown) => act(async () => settle(event)), finish: (value: unknown) => act(async () => finish(value)), signal: () => signal };
}

it("adds each finished photo at once and shows why another failed, while the rest still upload", async () => {
  render(<Harness />);
  const batch = startBatch(["one.jpg", "two.jpg", "three.jpg"]);
  expect(screen.getByRole("button", { name: "Stop uploads" })).toBeInTheDocument();

  await batch.settle({ index: 0, name: "one.jpg", status: "uploaded", media: photo("one") });
  expect(screen.getByTestId("pool")).toHaveTextContent("one");

  await batch.settle({ index: 1, name: "two.jpg", status: "failed", failure: {
    captureId: "c2", name: "two.jpg", kind: "server_setup", retryable: true,
    reason: "Photo storage refused the server's keys, so nothing can upload. Your file is kept on this phone. Tell the office.",
  } });
  const list = screen.getByRole("list", { name: "Photos being uploaded" });
  expect(within(list).getByText("Server needs fixing — tell the office")).toBeInTheDocument();
  expect(within(list).getByText(/refused the server's keys/)).toBeInTheDocument();
  expect(within(list).getByText("Uploading…")).toBeInTheDocument();
  expect(screen.getByText(/Uploading 1 photo\. Finished photos appear/)).toHaveTextContent("1 did not upload");

  await batch.settle({ index: 2, name: "three.jpg", status: "uploaded", media: photo("three") });
  await batch.finish({ results: [photo("one"), photo("three")], failed: [{}], failedCount: 1 });
  expect(screen.getByTestId("pool")).toHaveTextContent("one,three");
  expect(screen.queryByRole("button", { name: "Stop uploads" })).toBeNull();
  expect(screen.getByRole("alert")).toHaveTextContent("The reason is on each photo below");
});

it("Remove cancels the pending capture, keeps the original and clears the tile", async () => {
  render(<Harness />);
  const batch = startBatch(["two.jpg"]);
  await batch.settle({ index: 0, name: "two.jpg", status: "failed", failure: { captureId: "c2", name: "two.jpg", kind: "server", retryable: true, reason: "Storage did not answer." } });
  await batch.finish({ results: [], failed: [{}], failedCount: 1 });
  fireEvent.click(screen.getByRole("button", { name: "Remove two.jpg" }));
  await waitFor(() => expect(screen.queryByRole("list", { name: "Photos being uploaded" })).toBeNull());
  expect(mocks.getEvidence).toHaveBeenCalledWith("c2");
  expect(mocks.cancel).toHaveBeenCalledWith(expect.objectContaining({ id: "c2" }), scope);
});

it("a refused removal keeps the tile and says why", async () => {
  mocks.cancel.mockRejectedValueOnce(new Error("Capture removal was not confirmed. Keep the original and retry."));
  render(<Harness />);
  const batch = startBatch(["two.jpg"]);
  await batch.settle({ index: 0, name: "two.jpg", status: "failed", failure: { captureId: "c2", name: "two.jpg", kind: "server", retryable: true, reason: "Storage did not answer." } });
  await batch.finish({ results: [], failed: [{}], failedCount: 1 });
  fireEvent.click(screen.getByRole("button", { name: "Remove two.jpg" }));
  expect(await screen.findByText(/Not removed\. two\.jpg: Capture removal was not confirmed/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Remove two.jpg" })).toBeInTheDocument();
});

it("Stop uploads aborts the batch; files not started become Stopped with Remove, and Close still works", async () => {
  const onClose = vi.fn();
  render(<Harness onClose={onClose} />);
  const batch = startBatch(["one.jpg", "two.jpg"]);
  fireEvent.click(screen.getByRole("button", { name: "Stop uploads" }));
  expect(batch.signal().aborted).toBe(true);
  await batch.settle({ index: 1, name: "two.jpg", status: "not_started", captureId: "c2" });
  await batch.finish({ results: [], failed: [], failedCount: 0 });
  const list = screen.getByRole("list", { name: "Photos being uploaded" });
  expect(within(list).getAllByText("Stopped")).toHaveLength(2);
  expect(screen.getByRole("button", { name: "Remove all not uploaded" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Close bulk photos" }));
  expect(onClose).toHaveBeenCalled();
});

it("a file cut off by Stop uploads reads Stopped, not as a failure", async () => {
  render(<Harness />);
  const batch = startBatch(["one.jpg"]);
  fireEvent.click(screen.getByRole("button", { name: "Stop uploads" }));
  await batch.settle({ index: 0, name: "one.jpg", status: "failed", failure: { captureId: "c1", name: "one.jpg", kind: "needs_review", retryable: true, reason: "Upload interrupted. Retry the upload." } });
  await batch.finish({ results: [], failed: [{}], failedCount: 1 });
  const list = screen.getByRole("list", { name: "Photos being uploaded" });
  expect(within(list).getByText("Stopped")).toBeInTheDocument();
  expect(within(list).queryByText("Not confirmed")).toBeNull();
  expect(within(list).getByText("Not uploaded. The original is kept on this phone.")).toBeInTheDocument();
});
