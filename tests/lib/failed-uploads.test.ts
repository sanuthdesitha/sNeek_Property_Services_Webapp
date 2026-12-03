import { beforeEach, expect, it, vi } from "vitest";
import { clearFailedUploadGroup, getFailedUploadsSnapshot, replaceFailedUploadGroup, reportFailedUploads, resetFailedUploadsForTests, retryAllFailedUploads, type FailedUploadEntry } from "@/lib/uploads/failed-uploads";
import { subscribeActivityBatches } from "@/lib/client/activity-batches";

beforeEach(() => resetFailedUploadsForTests());

function entry(id: string, patch: Partial<FailedUploadEntry> = {}): FailedUploadEntry {
  return { id, group: "job", name: `${id}.jpg`, where: "Kitchen", kind: "network", retryable: true, message: "dropped", retry: vi.fn(async () => ({ ok: true as const })), ...patch };
}

it("retries every retryable failure once, together, with at most three at a time", async () => {
  let active = 0; let peak = 0;
  const slow = () => vi.fn(async () => { active++; peak = Math.max(peak, active); await new Promise(resolve => setTimeout(resolve, 5)); active--; return { ok: true as const }; });
  const items = ["a", "b", "c", "d", "e"].map(id => entry(id, { retry: slow(), group: id < "c" ? "fields" : "tasks" }));
  reportFailedUploads(items);
  await retryAllFailedUploads();
  items.forEach(item => expect(item.retry).toHaveBeenCalledOnce());
  expect(peak).toBeLessThanOrEqual(3);
  expect(getFailedUploadsSnapshot().entries).toEqual([]);
  expect(getFailedUploadsSnapshot().retrying).toBeNull();
});

it("a double tap starts one retry, and progress counts settled files", async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const first = entry("a", { retry: vi.fn(async () => { await gate; return { ok: true as const }; }) });
  reportFailedUploads([first, entry("b")]);
  const one = retryAllFailedUploads(); const two = retryAllFailedUploads();
  expect(one).toBe(two);
  await vi.waitFor(() => expect(getFailedUploadsSnapshot().retrying).toMatchObject({ total: 2, settled: 1 }));
  release(); await one;
  expect(first.retry).toHaveBeenCalledOnce();
});

it("keeps a file that fails again, with its new reason, and never retries a too-large file", async () => {
  const large = entry("big", { kind: "too_large", retryable: false });
  const again = entry("again", { retry: vi.fn(async () => ({ ok: false as const, kind: "busy" as const, retryable: true, message: "Server busy" })) });
  reportFailedUploads([large, again, entry("fine")]);
  await retryAllFailedUploads();
  expect(large.retry).not.toHaveBeenCalled();
  expect(getFailedUploadsSnapshot().entries.map(item => [item.id, item.kind])).toEqual([["big", "too_large"], ["again", "busy"]]);
});

it("a scan does not replace a file that is being retried, and clearing a group removes only its files", async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  reportFailedUploads([entry("a", { retry: vi.fn(async () => { await gate; return { ok: true as const }; }) }), entry("other", { group: "else" })]);
  const run = retryAllFailedUploads();
  replaceFailedUploadGroup("job", []);
  expect(getFailedUploadsSnapshot().entries.map(item => item.id)).toContain("a");
  release(); await run;
  clearFailedUploadGroup("else");
  expect(getFailedUploadsSnapshot().entries).toEqual([]);
});

it("reports the retry to the activity bar as one batch so its requests are not counted twice", async () => {
  const live: number[] = [];
  const stop = subscribeActivityBatches({ onLive: batches => live.push(batches.length), onEnd: () => {} });
  reportFailedUploads([entry("a")]);
  await retryAllFailedUploads();
  stop();
  expect(live).toContain(1);
  expect(live.at(-1)).toBe(0);
});
