// @vitest-environment node
// Security review 2026-12-14: quote reference images and shopping receipts
// were fetched by the server from any saved URL. Saved files are now read from
// storage by key; anything else goes through the address-checked fetch.
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ head: vi.fn(), get: vi.fn(), lookup: vi.fn(), fetch: vi.fn() }));
vi.mock("@/lib/s3", () => ({
  resolveS3: async () => ({ bucket: "bucket", client: {
    headObject: (args: unknown) => ({ promise: () => mocks.head(args) }),
    getObject: (args: unknown) => ({ promise: () => mocks.get(args), abort: vi.fn() }),
  } }),
}));
vi.mock("dns", () => ({ promises: { lookup: mocks.lookup } }));

import { fetchPublicUrlBytes } from "@/lib/security/safe-fetch";
import { attachmentStorageKey, loadAttachmentBytes } from "@/lib/uploads/stored-attachment";
import { assertSafePublicUrl } from "@/lib/security/ssrf";

const LIMITS = { maxBytes: 100, timeoutMs: 1_000, acceptKinds: ["image", "file"] as const };
const deps = { fetch: mocks.fetch as unknown as typeof fetch, checkUrl: assertSafePublicUrl };

function response(body: string, init: { status?: number; headers?: Record<string, string> } = {}) {
  return new Response(body, { status: init.status ?? 200, headers: { "content-type": "image/jpeg", ...(init.headers ?? {}) } });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.lookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
  mocks.head.mockResolvedValue({ ContentLength: 5, ContentType: "image/jpeg", ETag: '"tag"' });
  mocks.get.mockResolvedValue({ Body: Buffer.from("photo") });
  vi.stubGlobal("fetch", mocks.fetch);
});

describe("address-checked fetch", () => {
  it.each([
    "http://example.com/a.jpg",
    "https://localhost/a.jpg",
    "https://127.0.0.1/a.jpg",
    "https://169.254.169.254/latest/meta-data",
    "https://[::1]/a.jpg",
    "https://10.0.0.5/a.jpg",
    "file:///etc/passwd",
  ])("refuses %s without opening a connection", async (url) => {
    expect(await fetchPublicUrlBytes(url, fetchLimits(), deps)).toEqual({ ok: false, reason: "ADDRESS_NOT_ALLOWED" });
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("refuses a public name that resolves to a private address", async () => {
    mocks.lookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }, { address: "192.168.1.10", family: 4 }]);
    expect(await fetchPublicUrlBytes("https://images.example.com/a.jpg", fetchLimits(), deps)).toEqual({ ok: false, reason: "ADDRESS_NOT_ALLOWED" });
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("does not follow a redirect (it could point at an internal address)", async () => {
    mocks.fetch.mockResolvedValue(new Response(null, { status: 302, headers: { location: "http://169.254.169.254/" } }));
    expect(await fetchPublicUrlBytes("https://images.example.com/a.jpg", fetchLimits(), deps)).toEqual({ ok: false, reason: "REDIRECT_REFUSED", status: 302 });
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    expect(mocks.fetch.mock.calls[0][1]).toMatchObject({ redirect: "manual" });
  });

  it("enforces the byte limit on the declared length and while reading", async () => {
    mocks.fetch.mockResolvedValueOnce(response("x", { headers: { "content-length": "101" } }));
    expect(await fetchPublicUrlBytes("https://images.example.com/a.jpg", fetchLimits(), deps)).toEqual({ ok: false, reason: "TOO_LARGE" });
    mocks.fetch.mockResolvedValueOnce(response("x".repeat(101)));
    expect(await fetchPublicUrlBytes("https://images.example.com/a.jpg", fetchLimits(), deps)).toEqual({ ok: false, reason: "TOO_LARGE" });
  });

  it("refuses an unexpected content type and returns accepted bytes", async () => {
    mocks.fetch.mockResolvedValueOnce(response("<html>", { headers: { "content-type": "text/html" } }));
    expect(await fetchPublicUrlBytes("https://images.example.com/a.jpg", fetchLimits(), deps)).toEqual({ ok: false, reason: "WRONG_TYPE" });
    mocks.fetch.mockResolvedValueOnce(response("photo"));
    const ok = await fetchPublicUrlBytes("https://images.example.com/a.jpg", fetchLimits(), deps);
    expect(ok).toMatchObject({ ok: true, contentType: "image/jpeg" });
  });

  it("stops at the time limit", async () => {
    mocks.fetch.mockImplementation((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
    }));
    expect(await fetchPublicUrlBytes("https://images.example.com/a.jpg", { ...fetchLimits(), timeoutMs: 10 }, deps)).toEqual({ ok: false, reason: "TIMEOUT" });
  });
});

function fetchLimits() {
  return { maxBytes: 100, timeoutMs: 1_000, acceptContentType: (type: string) => type.startsWith("image/") };
}

describe("saved attachments are read from storage by key", () => {
  it("never requests the saved URL when the record has an upload key", async () => {
    const loaded = await loadAttachmentBytes({ key: "quote-references/u1/a.jpg", url: "http://169.254.169.254/latest/meta-data" }, LIMITS);
    expect(loaded).toMatchObject({ ok: true, from: "storage" });
    expect(mocks.head).toHaveBeenCalledWith({ Bucket: "bucket", Key: "quote-references/u1/a.jpg" });
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(mocks.lookup).not.toHaveBeenCalled();
  });

  it("refuses stored files over the limit or of the wrong kind, and reports a missing one", async () => {
    mocks.head.mockResolvedValueOnce({ ContentLength: 101, ContentType: "image/jpeg" });
    expect(await loadAttachmentBytes({ key: "k/u/a.jpg" }, LIMITS)).toEqual({ ok: false, reason: "TOO_LARGE" });
    mocks.head.mockResolvedValueOnce({ ContentLength: 5, ContentType: "text/html" });
    expect(await loadAttachmentBytes({ key: "k/u/a.html" }, LIMITS)).toEqual({ ok: false, reason: "WRONG_TYPE" });
    mocks.head.mockRejectedValueOnce({ code: "NotFound", statusCode: 404 });
    expect(await loadAttachmentBytes({ key: "k/u/a.jpg" }, LIMITS)).toEqual({ ok: false, reason: "NOT_FOUND" });
    expect(mocks.get).not.toHaveBeenCalled();
  });

  it("maps an old record's public storage link back to its key", () => {
    expect(attachmentStorageKey({ key: "https://cdn.test/quote-references/u1/a%20b.jpg", url: "https://cdn.test/quote-references/u1/a%20b.jpg" }, "https://cdn.test/")).toBe("quote-references/u1/a b.jpg");
    expect(attachmentStorageKey({ key: "../etc/passwd" }, "https://cdn.test")).toBeNull();
    expect(attachmentStorageKey({ key: "", url: "https://cdn.test/a/../b.jpg" }, "https://cdn.test")).toBeNull();
  });

  it("sends a record with only a foreign URL through the address check", async () => {
    const loaded = await loadAttachmentBytes({ key: "http://10.0.0.1/a.jpg", url: "http://10.0.0.1/a.jpg" }, LIMITS);
    expect(loaded).toEqual({ ok: false, reason: "ADDRESS_NOT_ALLOWED" });
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(mocks.head).not.toHaveBeenCalled();
  });
});
