import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CONCURRENCY_THREE_BYTES_PER_SECOND, CONCURRENCY_TWO_BYTES_PER_SECOND, CONCURRENCY_FOUR_BYTES_PER_SECOND,
  CONCURRENCY_FIVE_BYTES_PER_SECOND, CONCURRENCY_SIX_BYTES_PER_SECOND, MAX_CONCURRENCY, OFFLINE_WAIT_MS, PART_ATTEMPTS, PART_BACKOFF_MS,
  PART_CEILING_MS, PART_STALL_MS, chooseConcurrency, uploadMultipart,
  resetDirectRefusalMemory, DIRECT_REFUSAL_MEMORY_MS,
} from "@/lib/uploads/multipart-client";
import { FakeXhr } from "../helpers/fake-xhr";
import { UploadHttpError, classifyUploadError } from "@/lib/uploads/upload-errors";

// These cases drive the fetch fallback; XHR transfers are covered in
// the "XHR part transfers" block below with a scripted XMLHttpRequest.
beforeEach(() => { vi.stubGlobal("XMLHttpRequest", undefined); resetDirectRefusalMemory(); });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

function transport(part: () => Promise<Response>) {
  const fetcher = vi.fn(async (url: string) => {
    if (url.endsWith("presign-multipart")) return Response.json({ uploadId: "upload", key: "jobs/user/clip.mp4", partUrls: ["https://storage.test/part"] });
    if (url === "https://storage.test/part") return part();
    return Response.json({ key: "jobs/user/clip.mp4", url: "https://storage.test/clip.mp4" });
  });
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}

describe("multipart upload recovery", () => {
  it("commits the allocated key and upload id before dispatching any part", async () => {
    let persisted = false;
    const part = vi.fn(async () => { expect(persisted).toBe(true); return new Response(null, { headers: { etag: "receipt" } }); });
    transport(part);
    await uploadMultipart(new Blob(["video"]), "clip.mp4", "video/mp4", undefined, undefined, "jobs", async allocation => {
      expect(allocation).toEqual({ key: "jobs/user/clip.mp4", uploadId: "upload" });
      expect(part).not.toHaveBeenCalled(); persisted = true;
    });
    expect(part).toHaveBeenCalledOnce();
  });
  it("sends no bytes and aborts the empty allocation when durable identity persistence fails", async () => {
    const part = vi.fn(async () => new Response(null, { headers: { etag: "receipt" } }));
    const fetcher = transport(part);
    await expect(uploadMultipart(new Blob(["video"]), "clip.mp4", "video/mp4", undefined, undefined, "jobs", async () => {
      throw new Error("device quota");
    })).rejects.toThrow("device quota");
    expect(part).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledWith("/api/uploads/abort-multipart", expect.anything());
    expect(fetcher).not.toHaveBeenCalledWith("/api/uploads/complete-multipart", expect.anything());
  });
  it("streams via the application when browser-to-bucket requests are blocked", async () => {
    const fetcher = vi.fn(async (url: string) => {
      if (url.endsWith("presign-multipart")) return Response.json({ uploadId: "upload", key: "jobs/user/clip.mp4", partUrls: ["https://storage.test/part"] });
      if (url === "https://storage.test/part") throw new TypeError("Failed to fetch");
      if (url.startsWith("/api/uploads/part?")) return Response.json({ etag: "receipt" });
      return Response.json({ key: "jobs/user/clip.mp4", url: "https://storage.test/clip.mp4" });
    });
    vi.stubGlobal("fetch", fetcher);
    await expect(uploadMultipart(new Blob(["video"]), "clip.mp4", "video/mp4")).resolves.toHaveProperty("key");
    expect(fetcher).toHaveBeenCalledWith(expect.stringContaining("/api/uploads/part?"), expect.objectContaining({ method: "PUT" }));
    expect(fetcher).not.toHaveBeenCalledWith("/api/uploads/abort-multipart", expect.anything());
  });

  it("retries a transient part failure and completes only with its receipt", async () => {
    const part = vi.fn().mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { headers: { etag: '"receipt"' } }));
    const fetcher = transport(part);
    await uploadMultipart(new Blob(["video"]), "clip.mp4", "video/mp4");
    expect(part).toHaveBeenCalledTimes(2);
    expect(fetcher).toHaveBeenCalledWith("/api/uploads/complete-multipart", expect.objectContaining({
      body: JSON.stringify({ uploadId: "upload", key: "jobs/user/clip.mp4", parts: [{ PartNumber: 1, ETag: "receipt" }] }),
    }));
  });

  it("aborts incomplete storage uploads when CORS hides the receipt", async () => {
    const fetcher = transport(async () => new Response(null));
    await expect(uploadMultipart(new Blob(["video"]), "clip.mp4", "video/mp4")).rejects.toThrow("ETag");
    expect(fetcher).toHaveBeenCalledWith("/api/uploads/abort-multipart", expect.anything());
    expect(fetcher).not.toHaveBeenCalledWith("/api/uploads/complete-multipart", expect.anything());
  });

  it("does not initiate storage work after cancellation", async () => {
    const fetcher = transport(async () => new Response(null));
    const controller = new AbortController();
    controller.abort();
    await expect(uploadMultipart(new Blob(["video"]), "clip.mp4", "video/mp4", undefined, controller.signal)).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });
});

it("retains successful parts after a failed durable upload and resumes only missing bytes", async () => {
  const size = 5 * 1024 * 1024;
  const blob = new Blob([new Uint8Array(size + 3)]);
  let retry = false;
  const saved = vi.fn(async () => {});
  const fetcher = vi.fn(async (url: string, options?: RequestInit) => {
    if (url.endsWith("presign-multipart")) return Response.json({ key: "jobs/user/clip.mp4", uploadId: "upload", partUrls: ["https://storage.test/1", "https://storage.test/2"] });
    if (url.endsWith("resume-multipart")) return Response.json({ key: "jobs/user/clip.mp4", uploadId: "upload", partUrls: ["https://storage.test/1", "https://storage.test/2"], uploadedParts: [{ PartNumber: 1, ETag: "first", Size: size }] });
    if (url === "https://storage.test/1") return new Response(null, { headers: { etag: "first" } });
    if (url === "https://storage.test/2") return retry ? new Response(null, { headers: { etag: "second" } }) : new Response(null, { status: 503 });
    if (url.endsWith("complete-multipart")) {
      expect(JSON.parse(options!.body as string).parts).toEqual([{ PartNumber: 1, ETag: "first" }, { PartNumber: 2, ETag: "second" }]);
      return Response.json({ key: "jobs/user/clip.mp4", url: "https://cdn.test/clip.mp4" });
    }
    throw new Error(`Unexpected request ${url}`);
  });
  vi.stubGlobal("fetch", fetcher);
  // Five attempts with 1/2/4/8 s backoff run on fake timers.
  vi.useFakeTimers();
  const failedRun = expect(uploadMultipart(blob, "clip.mp4", "video/mp4", undefined, undefined, "jobs", saved)).rejects.toThrow("Part 2");
  await vi.runAllTimersAsync();
  await failedRun;
  vi.useRealTimers();
  expect(fetcher.mock.calls.filter(([url]) => url === "https://storage.test/2")).toHaveLength(5);
  expect(fetcher).not.toHaveBeenCalledWith("/api/uploads/abort-multipart", expect.anything());
  retry = true;
  await uploadMultipart(blob, "clip.mp4", "video/mp4", undefined, undefined, "jobs", saved, { key: "jobs/user/clip.mp4", uploadId: "upload" });
  expect(fetcher.mock.calls.filter(([url]) => url === "https://storage.test/1")).toHaveLength(1);
  expect(fetcher.mock.calls.filter(([url]) => url.endsWith("presign-multipart"))).toHaveLength(1);
});
it("accepts verified completion after the response was lost without sending more parts", async () => {
  const fetcher = vi.fn(async () => Response.json({ completed: true, key: "owned/key", url: "https://cdn.test/key" }));
  vi.stubGlobal("fetch", fetcher);
  await expect(uploadMultipart(new Blob(["video"]), "clip.mp4", "video/mp4", undefined, undefined, undefined, async () => {}, { key: "owned/key", uploadId: "upload" })).resolves.toEqual({ key: "owned/key", url: "https://cdn.test/key" });
  expect(fetcher).toHaveBeenCalledOnce();
});
it("refuses recovery into a different key", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ completed: true, key: "wrong/key", url: "https://cdn.test/key" })));
  await expect(uploadMultipart(new Blob(["video"]), "clip.mp4", "video/mp4", undefined, undefined, undefined, async () => {}, { key: "owned/key", uploadId: "upload" })).rejects.toThrow("different file");
});

it("uses the authenticated fallback when a signed URL expires", async () => {
  const fetcher = transport(async () => new Response(null, { status: 403 }));
  fetcher.mockImplementation(async (url: string) => {
    if (url.endsWith("presign-multipart")) return Response.json({ key: "jobs/user/clip.mp4", uploadId: "upload", partUrls: ["https://storage.test/part"] });
    if (url === "https://storage.test/part") return new Response(null, { status: 403 });
    if (url.startsWith("/api/uploads/part?")) return Response.json({ etag: "receipt" });
    return Response.json({ key: "jobs/user/clip.mp4", url: "https://cdn.test/clip.mp4" });
  });
  await expect(uploadMultipart(new Blob(["video"]), "clip.mp4", "video/mp4")).resolves.toHaveProperty("key");
  expect(fetcher).toHaveBeenCalledWith(expect.stringContaining("/api/uploads/part?"), expect.anything());
});
it("retries a part that hits the ceiling without progress on the same direct route, never the proxy", async () => {
  // Without XHR there is no byte progress, so only the absolute ceiling bounds
  // an attempt. A timeout is not a CORS refusal: the proxy is never used.
  vi.useFakeTimers();
  try {
    let directAttempts = 0;
    const fetcher = vi.fn(async (url: string, options?: RequestInit): Promise<Response> => {
      if (url.endsWith("presign-multipart")) return Response.json({ key: "jobs/user/clip.mp4", uploadId: "upload", partUrls: ["https://storage.test/part"] });
      if (url === "https://storage.test/part") {
        if (++directAttempts === 2) return new Response(null, { headers: { etag: "receipt" } });
        return new Promise((_resolve, reject) => options?.signal?.addEventListener("abort", () => reject(options!.signal!.reason), { once: true }));
      }
      if (url.startsWith("/api/uploads/part?")) throw new Error("A timeout must not switch to the proxy");
      return Response.json({ key: "jobs/user/clip.mp4", url: "https://cdn.test/clip.mp4" });
    });
    vi.stubGlobal("fetch", fetcher);
    const result = uploadMultipart(new Blob(["video"]), "clip.mp4", "video/mp4", undefined, undefined, undefined, async () => {});
    await vi.advanceTimersByTimeAsync(PART_CEILING_MS + 1_001);
    await expect(result).resolves.toHaveProperty("key");
    expect(directAttempts).toBe(2);
    expect(fetcher).not.toHaveBeenCalledWith(expect.stringContaining("/api/uploads/part?"), expect.anything());
  } finally { vi.useRealTimers(); }
});
it("keeps the durable allocation when a transfer is cancelled mid-request", async () => {
  const controller = new AbortController();
  const fetcher = vi.fn(async (url: string, options?: RequestInit): Promise<Response> => {
    if (url.endsWith("presign-multipart")) return Response.json({ key: "jobs/user/clip.mp4", uploadId: "upload", partUrls: ["https://storage.test/part"] });
    return new Promise((_resolve, reject) => {
      options?.signal?.addEventListener("abort", () => reject(options!.signal!.reason), { once: true });
      controller.abort();
    });
  });
  vi.stubGlobal("fetch", fetcher);
  await expect(uploadMultipart(new Blob(["video"]), "clip.mp4", "video/mp4", undefined, controller.signal, undefined, async () => {})).rejects.toThrow();
  expect(fetcher).toHaveBeenCalledTimes(2);
});
it("retains a durable upload when completion fails instead of deleting its parts", async () => {
  const fetcher = vi.fn(async (url: string) => {
    if (url.endsWith("presign-multipart")) return Response.json({ key: "jobs/user/clip.mp4", uploadId: "upload", partUrls: ["https://storage.test/part"] });
    if (url === "https://storage.test/part") return new Response(null, { headers: { etag: "receipt" } });
    return Response.json({ error: "Temporary completion failure" }, { status: 503 });
  });
  vi.stubGlobal("fetch", fetcher);
  await expect(uploadMultipart(new Blob(["video"]), "clip.mp4", "video/mp4", undefined, undefined, undefined, async () => {})).rejects.toThrow("Temporary completion failure");
  expect(fetcher).not.toHaveBeenCalledWith("/api/uploads/abort-multipart", expect.anything());
});


it("preserves saved parts when persisting a resumed allocation fails", async () => {
  const fetcher = vi.fn(async () => Response.json({
    key: "jobs/user/clip.mp4", uploadId: "upload",
    partUrls: ["https://storage.test/part"],
    uploadedParts: [{ PartNumber: 1, ETag: "saved", Size: 5 }],
  }));
  vi.stubGlobal("fetch", fetcher);
  await expect(uploadMultipart(new Blob(["video"]), "clip.mp4", "video/mp4", undefined, undefined, "jobs", async () => {
    throw new Error("device storage unavailable");
  }, { key: "jobs/user/clip.mp4", uploadId: "upload" })).rejects.toThrow("device storage unavailable");
  expect(fetcher).toHaveBeenCalledOnce();
  expect(fetcher).not.toHaveBeenCalledWith("/api/uploads/abort-multipart", expect.anything());
});

it.each(["presign-multipart", "resume-multipart", "complete-multipart"])("bounds a stalled %s request and preserves durable recovery", async endpoint => {
  vi.useFakeTimers();
  try {
    const fetcher = vi.fn(async (url: string, options?: RequestInit): Promise<Response> => {
      if (url.endsWith(endpoint)) return new Promise((_resolve, reject) => options?.signal?.addEventListener("abort", () => reject(options!.signal!.reason), { once: true }));
      if (url.endsWith("presign-multipart")) return Response.json({ key: "jobs/user/clip.mp4", uploadId: "upload", partUrls: ["https://storage.test/part"] });
      if (url === "https://storage.test/part") return new Response(null, { headers: { etag: "receipt" } });
      throw new Error(`Unexpected request ${url}`);
    });
    vi.stubGlobal("fetch", fetcher);
    const result = uploadMultipart(new Blob(["video"]), "clip.mp4", "video/mp4", undefined, undefined, "jobs", async () => {},
      endpoint === "resume-multipart" ? { key: "jobs/user/clip.mp4", uploadId: "upload" } : undefined);
    const assertion = expect(result).rejects.toThrow(/timed out/i);
    await vi.advanceTimersByTimeAsync(30_001);
    await assertion;
    expect(fetcher).not.toHaveBeenCalledWith("/api/uploads/abort-multipart", expect.anything());
    expect(fetcher.mock.calls.filter(([url]) => url.endsWith(endpoint))).toHaveLength(1);
  } finally { vi.useRealTimers(); }
});

it("keeps the timeout active while reading a part proxy receipt", async () => {
  vi.useFakeTimers();
  try {
    const fetcher = vi.fn(async (url: string, options?: RequestInit): Promise<Response> => {
      if (url.endsWith("presign-multipart")) return Response.json({ key: "jobs/user/clip.mp4", uploadId: "upload", partUrls: ["https://storage.test/part"] });
      if (url === "https://storage.test/part") throw new TypeError("CORS blocked");
      if (url.startsWith("/api/uploads/part?")) return {
        ok: true,
        json: () => new Promise((_resolve, reject) => options?.signal?.addEventListener("abort", () => reject(options!.signal!.reason), { once: true })),
      } as Response;
      throw new Error(`Unexpected request ${url}`);
    });
    vi.stubGlobal("fetch", fetcher);
    const result = uploadMultipart(new Blob(["video"]), "clip.mp4", "video/mp4", undefined, undefined, "jobs", async () => {});
    const assertion = expect(result).rejects.toThrow(/timed out/i);
    // Five ceiling-bounded proxy attempts with 1/2/4/8 s backoff between them.
    await vi.advanceTimersByTimeAsync(PART_ATTEMPTS * PART_CEILING_MS + 16_000);
    await assertion;
    expect(fetcher).not.toHaveBeenCalledWith("/api/uploads/complete-multipart", expect.anything());
    expect(fetcher).not.toHaveBeenCalledWith("/api/uploads/abort-multipart", expect.anything());
  } finally { vi.useRealTimers(); }
});


it("retries request timeouts for a part without allocating another upload", async () => {
  const part = vi.fn().mockResolvedValueOnce(new Response(null, { status: 408 }))
    .mockResolvedValueOnce(new Response(null, { headers: { etag: "receipt" } }));
  const fetcher = transport(part);
  await uploadMultipart(new Blob(["video"]), "clip.mp4", "video/mp4");
  expect(part).toHaveBeenCalledTimes(2);
  expect(fetcher.mock.calls.filter(([url]) => url.endsWith("presign-multipart"))).toHaveLength(1);
});

it.each([{ key: "wrong/key", url: "https://cdn.test/video" }, { key: "jobs/user/clip.mp4" }])("rejects an invalid completion receipt and retains recovery", async invalid => {
  const fetcher = transport(async () => new Response(null, { headers: { etag: "receipt" } }));
  fetcher.mockImplementation(async (url: string) => {
    if (url.endsWith("presign-multipart")) return Response.json({ key: "jobs/user/clip.mp4", uploadId: "upload", partUrls: ["https://storage.test/part"] });
    if (url === "https://storage.test/part") return new Response(null, { headers: { etag: "receipt" } });
    return Response.json(invalid);
  });
  await expect(uploadMultipart(new Blob(["video"]), "clip.mp4", "video/mp4", undefined, undefined, "jobs", async () => {})).rejects.toThrow("invalid completion receipt");
  expect(fetcher).not.toHaveBeenCalledWith("/api/uploads/abort-multipart", expect.anything());
});

it("rejects an empty file before allocating storage", async () => {
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  await expect(uploadMultipart(new Blob([]), "empty.mp4", "video/mp4")).rejects.toThrow("empty file");
  expect(fetcher).not.toHaveBeenCalled();
});

it("reports a non-JSON allocation rejection without sending file bytes", async () => {
  const fetcher = vi.fn(async () => new Response("gateway rejected", { status: 503 }));
  vi.stubGlobal("fetch", fetcher);
  await expect(uploadMultipart(new Blob(["video"]), "clip.mp4", "video/mp4")).rejects.toThrow("Upload request failed (503)");
  expect(fetcher).toHaveBeenCalledOnce();
});

it.each([
  { key: "" }, { uploadId: "" }, { partUrls: null }, { partUrls: [] }, { partUrls: [""] }, { partUrls: [42] },
])("rejects an invalid allocation before transferring any bytes", async invalid => {
  const fetcher = vi.fn(async () => Response.json({ key: "jobs/user/clip.mp4", uploadId: "upload", partUrls: ["https://storage.test/part"], ...invalid }));
  vi.stubGlobal("fetch", fetcher);
  await expect(uploadMultipart(new Blob(["video"]), "clip.mp4", "video/mp4")).rejects.toThrow("invalid upload allocation");
  expect(fetcher).toHaveBeenCalledOnce();
});

it.each([
  { PartNumber: 0.5, ETag: "saved", Size: 5 }, { PartNumber: 0, ETag: "saved", Size: 5 },
  { PartNumber: 2, ETag: "saved", Size: 5 }, { PartNumber: 1, ETag: "", Size: 5 },
  { PartNumber: 1, ETag: "saved", Size: 4 },
])("rejects invalid retained part metadata without resending the original", async part => {
  const fetcher = vi.fn(async () => Response.json({ key: "jobs/user/clip.mp4", uploadId: "upload", partUrls: ["https://storage.test/part"], uploadedParts: [part] }));
  vi.stubGlobal("fetch", fetcher);
  await expect(uploadMultipart(new Blob(["video"]), "clip.mp4", "video/mp4", undefined, undefined, "jobs", async () => {}, { key: "jobs/user/clip.mp4", uploadId: "upload" })).rejects.toThrow("invalid saved video parts");
  expect(fetcher).toHaveBeenCalledOnce();
});

it("rejects duplicate retained parts rather than double-counting upload progress", async () => {
  const part = { PartNumber: 1, ETag: "saved", Size: 5 };
  const fetcher = vi.fn(async () => Response.json({ key: "jobs/user/clip.mp4", uploadId: "upload", partUrls: ["https://storage.test/part"], uploadedParts: [part, part] }));
  vi.stubGlobal("fetch", fetcher);
  const progress = vi.fn();
  await expect(uploadMultipart(new Blob(["video"]), "clip.mp4", "video/mp4", progress, undefined, "jobs", async () => {}, { key: "jobs/user/clip.mp4", uploadId: "upload" })).rejects.toThrow("invalid saved video parts");
  expect(fetcher).toHaveBeenCalledOnce();
  expect(progress).not.toHaveBeenCalled();
});

it.each([undefined, ""])("rejects a recovered completion without a usable URL", async url => {
  const fetcher = vi.fn(async () => Response.json({ completed: true, key: "jobs/user/clip.mp4", url }));
  vi.stubGlobal("fetch", fetcher);
  await expect(uploadMultipart(new Blob(["video"]), "clip.mp4", "video/mp4", undefined, undefined, "jobs", async () => {}, { key: "jobs/user/clip.mp4", uploadId: "upload" })).rejects.toThrow("receipt is missing");
  expect(fetcher).toHaveBeenCalledOnce();
});

it("reports full progress after exact-key completion recovery without sending parts", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ completed: true, key: "jobs/user/clip.mp4", url: "/video" })));
  const progress = vi.fn();
  await uploadMultipart(new Blob(["video"]), "clip.mp4", "video/mp4", progress, undefined, "jobs", async () => {}, { key: "jobs/user/clip.mp4", uploadId: "upload" });
  expect(progress).toHaveBeenCalledOnce();
  expect(progress).toHaveBeenCalledWith({ bytesUploaded: 5, totalBytes: 5, partsCompleted: 1, partsTotal: 1 });
});

it("reports confirmed progress and completes after a transient proxy rejection", async () => {
  vi.useFakeTimers();
  try {
    let proxies = 0;
    const fetcher = vi.fn(async (url: string) => {
      if (url.endsWith("presign-multipart")) return Response.json({ key: "jobs/user/clip.mp4", uploadId: "upload", partUrls: ["https://storage.test/part"] });
      if (url === "https://storage.test/part") throw new TypeError("CORS blocked");
      if (url.startsWith("/api/uploads/part?")) return ++proxies === 1 ? new Response(null, { status: 429 }) : Response.json({ etag: "receipt" });
      if (url.endsWith("complete-multipart")) return Response.json({ key: "jobs/user/clip.mp4", url: "/video" });
      throw new Error(`Unexpected request ${url}`);
    });
    vi.stubGlobal("fetch", fetcher);
    const progress = vi.fn();
    const result = uploadMultipart(new Blob(["video"]), "clip.mp4", "video/mp4", progress, undefined, "jobs", async () => {});
    await vi.runAllTimersAsync();
    await expect(result).resolves.toHaveProperty("key", "jobs/user/clip.mp4");
    expect(proxies).toBe(2);
    expect(progress).toHaveBeenNthCalledWith(1, { bytesUploaded: 0, totalBytes: 5, partsCompleted: 0, partsTotal: 1 });
    expect(progress).toHaveBeenLastCalledWith({ bytesUploaded: 5, totalBytes: 5, partsCompleted: 1, partsTotal: 1 });
    expect(fetcher.mock.calls.filter(([url]) => url === "https://storage.test/part")).toHaveLength(1);
  } finally { vi.useRealTimers(); }
});

it("stops immediately on a permanent proxy denial and keeps durable recovery metadata", async () => {
  const fetcher = vi.fn(async (url: string) => {
    if (url.endsWith("presign-multipart")) return Response.json({ key: "jobs/user/clip.mp4", uploadId: "upload", partUrls: ["https://storage.test/part"] });
    if (url === "https://storage.test/part") throw new TypeError("CORS blocked");
    return new Response(null, { status: 401 });
  });
  vi.stubGlobal("fetch", fetcher);
  await expect(uploadMultipart(new Blob(["video"]), "clip.mp4", "video/mp4", undefined, undefined, "jobs", async () => {})).rejects.toThrow("Part 1 upload failed (401)");
  expect(fetcher).toHaveBeenCalledTimes(3);
  expect(fetcher).not.toHaveBeenCalledWith("/api/uploads/abort-multipart", expect.anything());
});

it("does not retry a part the server cannot store until the office fixes it, and keeps its reason (2026-12-21)", async () => {
  const fetcher = vi.fn(async (url: string) => {
    if (url.endsWith("presign-multipart")) return Response.json({ key: "jobs/user/clip.mp4", uploadId: "upload", partUrls: ["https://storage.test/part"] });
    if (url === "https://storage.test/part") throw new TypeError("CORS blocked");
    return Response.json({ error: "The server is out of disk space, so uploads cannot be saved.", code: "SERVER_DISK_FULL" }, { status: 507 });
  });
  vi.stubGlobal("fetch", fetcher);
  const failure = await uploadMultipart(new Blob(["video"]), "clip.mp4", "video/mp4", undefined, undefined, "jobs", async () => {}).catch(error => error);
  expect(failure).toBeInstanceOf(UploadHttpError);
  expect(failure).toMatchObject({ status: 507, code: "SERVER_DISK_FULL", message: "The server is out of disk space, so uploads cannot be saved." });
  expect(classifyUploadError(failure)).toEqual({ kind: "server_setup", transient: false, retryable: true });
  expect(fetcher).toHaveBeenCalledTimes(3);
});

describe("XHR part transfers", () => {
  const KEY = "jobs/user/clip.mp4";
  const MB5 = 5 * 1024 * 1024;
  let online = true;

  beforeEach(() => {
    FakeXhr.reset();
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
    online = true;
    vi.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
    vi.useFakeTimers();
  });
  afterEach(() => { vi.restoreAllMocks(); });

  function control(extra: (url: string, options?: RequestInit) => Response | undefined = () => undefined) {
    const fetcher = vi.fn(async (url: string, options?: RequestInit) => {
      const custom = extra(url, options);
      if (custom) return custom;
      if (url.endsWith("presign-multipart")) {
        const count = JSON.parse(options!.body as string).partsCount as number;
        return Response.json({ uploadId: "upload", key: KEY, partUrls: Array.from({ length: count }, (_, index) => `https://storage.test/${index + 1}`) });
      }
      if (url.endsWith("complete-multipart")) return Response.json({ key: KEY, url: "https://cdn.test/clip.mp4" });
      throw new Error(`Unexpected request ${url}`);
    });
    vi.stubGlobal("fetch", fetcher);
    return fetcher;
  }
  const directUrls = () => FakeXhr.instances.filter(xhr => xhr.url.startsWith("https://storage.test/")).map(xhr => xhr.url);
  const proxied = () => FakeXhr.instances.filter(xhr => xhr.url.startsWith("/api/uploads/part?"));

  it("completes a slow but moving part that takes far longer than two minutes", async () => {
    control();
    FakeXhr.onSend = xhr => {
      let sent = 0;
      const tick = () => {
        sent += 100;
        xhr.progress(sent);
        if (sent >= 1_000) xhr.respond(200, { etag: "receipt" });
        else setTimeout(tick, 30_000);
      };
      setTimeout(tick, 30_000);
    };
    const result = uploadMultipart(new Blob([new Uint8Array(1_000)]), "clip.mp4", "video/mp4", undefined, undefined, "jobs", async () => {});
    await vi.advanceTimersByTimeAsync(301_000);
    await expect(result).resolves.toEqual({ key: KEY, url: "https://cdn.test/clip.mp4" });
    expect(FakeXhr.instances).toHaveLength(1);
    expect(FakeXhr.instances[0].aborted).toBe(false);
  });

  it("retries a stalled part on the same direct route instead of switching to the proxy", async () => {
    control();
    const advice = vi.fn();
    FakeXhr.onSend = xhr => {
      if (FakeXhr.instances.length === 1) { xhr.progress(200); return; } // then silence
      xhr.progress(1_000);
      xhr.respond(200, { etag: "receipt" });
    };
    const result = uploadMultipart(new Blob([new Uint8Array(1_000)]), "clip.mp4", "video/mp4", undefined, undefined, "jobs", async () => {}, undefined, { onConnectionAdvice: advice });
    await vi.advanceTimersByTimeAsync(PART_STALL_MS - 1);
    expect(FakeXhr.instances).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(PART_BACKOFF_MS[0] + 2);
    await expect(result).resolves.toHaveProperty("key", KEY);
    expect(FakeXhr.instances[0].aborted).toBe(true);
    expect(directUrls()).toEqual(["https://storage.test/1", "https://storage.test/1"]);
    expect(proxied()).toHaveLength(0);
    expect(advice).toHaveBeenCalledWith("slow");
  });

  it("still streams through the application when the bucket refuses the browser immediately", async () => {
    control();
    FakeXhr.onSend = xhr => {
      if (xhr.url.startsWith("https://storage.test/")) xhr.fail();
      else xhr.respond(200, {}, JSON.stringify({ etag: "receipt" }));
    };
    const result = uploadMultipart(new Blob([new Uint8Array(1_000)]), "clip.mp4", "video/mp4", undefined, undefined, "jobs", async () => {});
    await vi.runAllTimersAsync();
    await expect(result).resolves.toHaveProperty("key", KEY);
    expect(proxied()).toHaveLength(1);
    expect(proxied()[0].requestHeaders["x-upload-size"]).toBe("1000");
  });

  it("streams through the application when storage refuses a fully sent part without CORS headers", async () => {
    // 2026-12-17: a signature or policy refusal from the bucket arrives after the
    // whole body left, and the browser sees only a network error.
    control();
    FakeXhr.onSend = xhr => {
      if (xhr.url.startsWith("https://storage.test/")) { xhr.progress(1_000); xhr.fail(); return; }
      xhr.respond(200, {}, JSON.stringify({ etag: "receipt" }));
    };
    const result = uploadMultipart(new Blob([new Uint8Array(1_000)]), "clip.mp4", "video/mp4", undefined, undefined, "jobs", async () => {});
    await vi.runAllTimersAsync();
    await expect(result).resolves.toHaveProperty("key", KEY);
    expect(directUrls()).toHaveLength(1);
    expect(proxied()).toHaveLength(1);
  });

  it("retries a drop after bytes moved on the same route", async () => {
    control();
    FakeXhr.onSend = xhr => {
      if (FakeXhr.instances.length === 1) { xhr.progress(400); xhr.fail(); return; }
      xhr.respond(200, { etag: "receipt" });
    };
    const result = uploadMultipart(new Blob([new Uint8Array(1_000)]), "clip.mp4", "video/mp4", undefined, undefined, "jobs", async () => {});
    await vi.runAllTimersAsync();
    await expect(result).resolves.toHaveProperty("key", KEY);
    expect(directUrls()).toHaveLength(2);
    expect(proxied()).toHaveLength(0);
  });

  it("retries storage's idle-socket rejection rather than treating it as permanent", async () => {
    control();
    FakeXhr.onSend = xhr => {
      if (FakeXhr.instances.length === 1) xhr.respond(400, {}, "<Error><Code>RequestTimeout</Code></Error>");
      else xhr.respond(200, { etag: "receipt" });
    };
    const result = uploadMultipart(new Blob([new Uint8Array(1_000)]), "clip.mp4", "video/mp4", undefined, undefined, "jobs", async () => {});
    await vi.runAllTimersAsync();
    await expect(result).resolves.toHaveProperty("key", KEY);
    expect(directUrls()).toHaveLength(2);
  });

  it("refreshes expired part URLs through recovery for a long upload and keeps the bucket route", async () => {
    const fetcher = control(url => {
      if (url.endsWith("resume-multipart")) return Response.json({ key: KEY, uploadId: "upload", partUrls: ["https://storage.test/1?fresh", "https://storage.test/2?fresh"], uploadedParts: [] });
    });
    FakeXhr.onSend = xhr => {
      if (xhr.url === "https://storage.test/1") {
        // A slow first part: still moving, done after six minutes.
        let elapsed = 0;
        const tick = () => {
          elapsed += 30_000;
          xhr.progress(Math.min(MB5, Math.round(MB5 * elapsed / 360_000)));
          if (elapsed >= 360_000) xhr.respond(200, { etag: "first" }); else setTimeout(tick, 30_000);
        };
        setTimeout(tick, 30_000);
      } else if (xhr.url === "https://storage.test/2") xhr.respond(403);
      else if (xhr.url === "https://storage.test/2?fresh") xhr.respond(200, { etag: "second" });
      else xhr.respond(500);
    };
    const result = uploadMultipart(new Blob([new Uint8Array(MB5 + 10)]), "clip.mp4", "video/mp4", undefined, undefined, "jobs", async () => {});
    await vi.advanceTimersByTimeAsync(400_000);
    await expect(result).resolves.toHaveProperty("key", KEY);
    const resumeCall = fetcher.mock.calls.find(([url]) => url.endsWith("resume-multipart"));
    expect(JSON.parse(resumeCall![1]!.body as string)).toMatchObject({ key: KEY, uploadId: "upload", size: MB5 + 10, partSize: MB5 });
    expect(proxied()).toHaveLength(0);
    expect(fetcher.mock.calls.filter(([url]) => url.endsWith("presign-multipart"))).toHaveLength(1);
    const completion = fetcher.mock.calls.find(([url]) => url.endsWith("complete-multipart"));
    expect(JSON.parse(completion![1]!.body as string).parts).toEqual([{ PartNumber: 1, ETag: "first" }, { PartNumber: 2, ETag: "second" }]);
  });

  it("uses the proxy for a 403 when the refreshed allocation is not the same live upload", async () => {
    control(url => {
      if (url.endsWith("resume-multipart")) return Response.json({ key: KEY, uploadId: "different", partUrls: ["https://storage.test/x"], uploadedParts: [] });
    });
    FakeXhr.onSend = xhr => {
      if (xhr.url.startsWith("/api/uploads/part?")) xhr.respond(200, {}, JSON.stringify({ etag: "receipt" }));
      else xhr.respond(403);
    };
    const result = uploadMultipart(new Blob([new Uint8Array(1_000)]), "clip.mp4", "video/mp4", undefined, undefined, "jobs", async () => {});
    await vi.runAllTimersAsync();
    await expect(result).resolves.toHaveProperty("key", KEY);
    expect(proxied()).toHaveLength(1);
    expect(proxied()[0].url).toContain("uploadId=upload");
  });

  it("starts later files on the proxy after a refusal, and tries direct again once the memory lapses (2026-12-18)", async () => {
    control(url => {
      if (url.endsWith("resume-multipart")) return Response.json({ key: KEY, uploadId: "different", partUrls: ["https://storage.test/x"], uploadedParts: [] });
    });
    FakeXhr.onSend = xhr => {
      if (xhr.url.startsWith("/api/uploads/part?")) xhr.respond(200, {}, JSON.stringify({ etag: "receipt" }));
      else xhr.respond(403);
    };
    const direct = () => FakeXhr.instances.filter(xhr => !xhr.url.startsWith("/api/uploads/part?")).length;
    const send = () => uploadMultipart(new Blob([new Uint8Array(1_000)]), "photo.jpg", "image/jpeg", undefined, undefined, "jobs", async () => {});
    const first = send();
    await vi.runAllTimersAsync();
    await expect(first).resolves.toHaveProperty("key", KEY);
    const directAfterFirst = direct();
    expect(directAfterFirst).toBeGreaterThan(0);

    const second = send();
    await vi.runAllTimersAsync();
    await expect(second).resolves.toHaveProperty("key", KEY);
    expect(direct()).toBe(directAfterFirst);
    expect(proxied()).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(DIRECT_REFUSAL_MEMORY_MS + 1);
    const third = send();
    await vi.runAllTimersAsync();
    await expect(third).resolves.toHaveProperty("key", KEY);
    expect(direct()).toBeGreaterThan(directAfterFirst);
  });

  it("waits for the connection to return while offline instead of spending attempts", async () => {
    control();
    const advice = vi.fn();
    online = false;
    FakeXhr.onSend = xhr => xhr.respond(200, { etag: "receipt" });
    const result = uploadMultipart(new Blob([new Uint8Array(1_000)]), "clip.mp4", "video/mp4", undefined, undefined, "jobs", async () => {}, undefined, { onConnectionAdvice: advice });
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    expect(FakeXhr.instances).toHaveLength(0);
    expect(advice).toHaveBeenCalledWith("offline");
    online = true;
    window.dispatchEvent(new Event("online"));
    await vi.runAllTimersAsync();
    await expect(result).resolves.toHaveProperty("key", KEY);
    expect(FakeXhr.instances).toHaveLength(1);
  });

  it("does not count a failure that happened while offline as an attempt", async () => {
    control();
    FakeXhr.onSend = xhr => {
      if (FakeXhr.instances.length <= PART_ATTEMPTS) {
        online = false;
        xhr.progress(10);
        xhr.fail();
        setTimeout(() => { online = true; window.dispatchEvent(new Event("online")); }, 10_000);
        return;
      }
      xhr.respond(200, { etag: "receipt" });
    };
    const result = uploadMultipart(new Blob([new Uint8Array(1_000)]), "clip.mp4", "video/mp4", undefined, undefined, "jobs", async () => {});
    await vi.runAllTimersAsync();
    await expect(result).resolves.toHaveProperty("key", KEY);
    expect(FakeXhr.instances).toHaveLength(PART_ATTEMPTS + 1);
  });

  it("gives up with a clear message after the bounded offline wait and keeps durable recovery", async () => {
    const fetcher = control();
    const failure = vi.fn();
    online = false;
    const result = uploadMultipart(new Blob([new Uint8Array(1_000)]), "clip.mp4", "video/mp4", undefined, undefined, "jobs", async () => {}, undefined, { onFailureStats: failure });
    const assertion = expect(result).rejects.toThrow(/offline/);
    await vi.advanceTimersByTimeAsync(OFFLINE_WAIT_MS + 1);
    await assertion;
    expect(failure).toHaveBeenCalledWith(expect.objectContaining({ failureMode: "offline", partsCompleted: 0 }));
    expect(fetcher).not.toHaveBeenCalledWith("/api/uploads/abort-multipart", expect.anything());
  });

  it("reports monotonic byte progress across a retry without double counting, ending at the total", async () => {
    control();
    FakeXhr.onSend = xhr => {
      if (FakeXhr.instances.length === 1) { xhr.progress(300); xhr.progress(600); xhr.fail(); return; }
      xhr.progress(200); xhr.progress(800); xhr.progress(1_000);
      xhr.respond(200, { etag: "receipt" });
    };
    const progress = vi.fn();
    const result = uploadMultipart(new Blob([new Uint8Array(1_000)]), "clip.mp4", "video/mp4", progress, undefined, "jobs", async () => {});
    await vi.runAllTimersAsync();
    await result;
    const bytes = progress.mock.calls.map(([p]) => p.bytesUploaded);
    expect(bytes).toEqual([0, 300, 600, 600, 800, 1_000, 1_000]);
    for (let index = 1; index < bytes.length; index++) expect(bytes[index]).toBeGreaterThanOrEqual(bytes[index - 1]);
    expect(progress).toHaveBeenLastCalledWith({ bytesUploaded: 1_000, totalBytes: 1_000, partsCompleted: 1, partsTotal: 1 });
  });

  it("sends one part at a time after a slow first part", async () => {
    control();
    FakeXhr.onSend = xhr => {
      // About 87 KB/s, moving throughout: below the two-part threshold.
      setTimeout(() => xhr.progress(xhr.body!.size / 2), 30_000);
      setTimeout(() => { xhr.progress(xhr.body!.size); xhr.respond(200, { etag: `e${FakeXhr.instances.length}` }); }, 60_000);
    };
    const result = uploadMultipart(new Blob([new Uint8Array(MB5 * 4)]), "clip.mp4", "video/mp4", undefined, undefined, "jobs", async () => {});
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    await expect(result).resolves.toHaveProperty("key", KEY);
    expect(FakeXhr.instances).toHaveLength(4);
    expect(FakeXhr.maxOpen).toBe(1);
  });

  it("sends three parts at once after a fast first part", async () => {
    control();
    FakeXhr.onSend = xhr => {
      setTimeout(() => { xhr.progress(xhr.body!.size); xhr.respond(200, { etag: `e${FakeXhr.instances.length}` }); }, 1_000);
    };
    const result = uploadMultipart(new Blob([new Uint8Array(MB5 * 4)]), "clip.mp4", "video/mp4", undefined, undefined, "jobs", async () => {});
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(result).resolves.toHaveProperty("key", KEY);
    expect(FakeXhr.instances).toHaveLength(4);
    expect(FakeXhr.maxOpen).toBe(3);
  });

  it("chooses concurrency from measured speed at the stated thresholds", () => {
    expect(chooseConcurrency(null)).toBe(1);
    expect(chooseConcurrency(CONCURRENCY_TWO_BYTES_PER_SECOND - 1)).toBe(1);
    expect(chooseConcurrency(CONCURRENCY_TWO_BYTES_PER_SECOND)).toBe(2);
    expect(chooseConcurrency(CONCURRENCY_THREE_BYTES_PER_SECOND)).toBe(3);
    expect(chooseConcurrency(CONCURRENCY_FOUR_BYTES_PER_SECOND)).toBe(4);
    expect(chooseConcurrency(CONCURRENCY_FIVE_BYTES_PER_SECOND)).toBe(5);
    expect(chooseConcurrency(CONCURRENCY_SIX_BYTES_PER_SECOND)).toBe(6);
    expect(chooseConcurrency(CONCURRENCY_SIX_BYTES_PER_SECOND * 100)).toBe(MAX_CONCURRENCY);
  });

  it("uses six parts at once on a fast connection", async () => {
    control();
    FakeXhr.onSend = xhr => {
      setTimeout(() => { xhr.progress(xhr.body!.size); xhr.respond(200, { etag: `e${FakeXhr.instances.length}` }); }, 1_000);
    };
    const result = uploadMultipart(new Blob([new Uint8Array(MB5 * 12)]), "clip.mp4", "video/mp4", undefined, undefined, "jobs", async () => {});
    await vi.advanceTimersByTimeAsync(20_000);
    await expect(result).resolves.toHaveProperty("key", KEY);
    expect(FakeXhr.instances).toHaveLength(12);
    expect(FakeXhr.maxOpen).toBe(6);
  });

  it("raises parts in flight again after a stall once parts finish cleanly", async () => {
    control();
    FakeXhr.onSend = xhr => {
      // The probe stalls once, then every part is fast.
      if (FakeXhr.instances.length === 1) return;
      setTimeout(() => { xhr.progress(xhr.body!.size); xhr.respond(200, { etag: `e${FakeXhr.instances.length}` }); }, 500);
    };
    const result = uploadMultipart(new Blob([new Uint8Array(MB5 * 16)]), "clip.mp4", "video/mp4", undefined, undefined, "jobs", async () => {});
    await vi.advanceTimersByTimeAsync(PART_STALL_MS + 60_000);
    await expect(result).resolves.toHaveProperty("key", KEY);
    expect(FakeXhr.maxOpen).toBeGreaterThan(1);
  });

  it("goes one part at a time straight after a stall", async () => {
    control();
    FakeXhr.onSend = xhr => {
      // The probe stalls once, then every part is fast.
      if (FakeXhr.instances.length === 1) return;
      setTimeout(() => { xhr.progress(xhr.body!.size); xhr.respond(200, { etag: `e${FakeXhr.instances.length}` }); }, 500);
    };
    const result = uploadMultipart(new Blob([new Uint8Array(MB5 * 4)]), "clip.mp4", "video/mp4", undefined, undefined, "jobs", async () => {});
    await vi.advanceTimersByTimeAsync(PART_STALL_MS + 20_000);
    await expect(result).resolves.toHaveProperty("key", KEY);
    expect(FakeXhr.maxOpen).toBe(1);
  });

  it("cancelling mid-part aborts the request, uses no fallback and keeps the durable allocation", async () => {
    const fetcher = control();
    const controller = new AbortController();
    const failure = vi.fn();
    FakeXhr.onSend = xhr => { xhr.progress(400); };
    const result = uploadMultipart(new Blob([new Uint8Array(1_000)]), "clip.mp4", "video/mp4", undefined, controller.signal, "jobs", async () => {}, undefined, { onFailureStats: failure });
    await vi.advanceTimersByTimeAsync(1_000);
    controller.abort(new Error("cleaner cancelled"));
    await expect(result).rejects.toThrow("cleaner cancelled");
    await vi.runAllTimersAsync();
    expect(FakeXhr.instances).toHaveLength(1);
    expect(FakeXhr.instances[0].aborted).toBe(true);
    expect(proxied()).toHaveLength(0);
    expect(fetcher).not.toHaveBeenCalledWith("/api/uploads/abort-multipart", expect.anything());
    expect(fetcher).not.toHaveBeenCalledWith("/api/uploads/complete-multipart", expect.anything());
    expect(failure).not.toHaveBeenCalled();
  });

  it("resumes without re-sending confirmed parts or allocating again", async () => {
    const fetcher = control(url => {
      if (url.endsWith("resume-multipart")) return Response.json({ key: KEY, uploadId: "upload", partUrls: ["https://storage.test/1", "https://storage.test/2"], uploadedParts: [{ PartNumber: 1, ETag: "first", Size: MB5 }] });
    });
    FakeXhr.onSend = xhr => xhr.respond(200, { etag: "second" });
    const progress = vi.fn();
    const result = uploadMultipart(new Blob([new Uint8Array(MB5 + 3)]), "clip.mp4", "video/mp4", progress, undefined, "jobs", async () => {}, { key: KEY, uploadId: "upload" });
    await vi.runAllTimersAsync();
    await expect(result).resolves.toHaveProperty("key", KEY);
    expect(directUrls()).toEqual(["https://storage.test/2"]);
    expect(fetcher).not.toHaveBeenCalledWith(expect.stringContaining("presign-multipart"), expect.anything());
    expect(progress.mock.calls[0][0]).toEqual({ bytesUploaded: MB5, totalBytes: MB5 + 3, partsCompleted: 1, partsTotal: 2 });
  });

  it("hands failure diagnostics to the caller without URLs or keys", async () => {
    control();
    const failure = vi.fn();
    FakeXhr.onSend = xhr => { xhr.progress(100); }; // every attempt stalls
    const result = uploadMultipart(new Blob([new Uint8Array(1_000)]), "clip.mp4", "video/mp4", undefined, undefined, "jobs", async () => {}, undefined, { onFailureStats: failure });
    const assertion = expect(result).rejects.toThrow(/stalled/);
    await vi.advanceTimersByTimeAsync(PART_ATTEMPTS * PART_STALL_MS + 20_000);
    await assertion;
    expect(failure).toHaveBeenCalledOnce();
    const stats = failure.mock.calls[0][0];
    expect(stats).toEqual({
      bytesPerSecond: expect.any(Number), partsCompleted: 0, partsTotal: 1, route: "direct",
      concurrency: 1, stalls: PART_ATTEMPTS, failureMode: "stalled", lastStatus: null,
    });
    expect(JSON.stringify(stats)).not.toMatch(/storage\.test|jobs\/user|upload"/);
    expect(directUrls()).toHaveLength(PART_ATTEMPTS);
  });

  it("reports a refusal with its status", async () => {
    control();
    const failure = vi.fn();
    FakeXhr.onSend = xhr => xhr.respond(400, {}, "<Error><Code>InvalidArgument</Code></Error>");
    const result = uploadMultipart(new Blob([new Uint8Array(1_000)]), "clip.mp4", "video/mp4", undefined, undefined, "jobs", async () => {}, undefined, { onFailureStats: failure });
    const assertion = expect(result).rejects.toThrow("Part 1 upload failed (400)");
    await vi.runAllTimersAsync();
    await assertion;
    expect(failure).toHaveBeenCalledWith(expect.objectContaining({ failureMode: "refused", lastStatus: 400, route: "direct" }));
    expect(FakeXhr.instances).toHaveLength(1);
  });

  it("tells the person when the measured speed is very low", async () => {
    control();
    const advice = vi.fn();
    FakeXhr.onSend = xhr => {
      // 20 KB/s, still moving.
      let sent = 0;
      const tick = () => {
        sent = Math.min(xhr.body!.size, sent + 20 * 1024);
        xhr.progress(sent);
        if (sent >= xhr.body!.size) xhr.respond(200, { etag: "receipt" }); else setTimeout(tick, 1_000);
      };
      setTimeout(tick, 1_000);
    };
    const result = uploadMultipart(new Blob([new Uint8Array(MB5)]), "clip.mp4", "video/mp4", undefined, undefined, "jobs", async () => {}, undefined, { onConnectionAdvice: advice });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(advice).toHaveBeenCalledWith("slow");
    expect(advice).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(300_000);
    await expect(result).resolves.toHaveProperty("key", KEY);
    expect(advice).toHaveBeenCalledOnce();
  });
});
