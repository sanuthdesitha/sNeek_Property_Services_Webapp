import { afterEach, beforeEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ multipart: vi.fn() }));
vi.mock("@/lib/uploads/multipart-client", () => ({ uploadMultipart: m.multipart }));
import { postUploadForm } from "@/lib/uploads/upload-form";
import { UploadHttpError } from "@/lib/uploads/upload-errors";

const fetchMock = vi.fn();
beforeEach(() => { vi.resetAllMocks(); vi.stubGlobal("fetch", fetchMock); fetchMock.mockResolvedValue(new Response(JSON.stringify({ key: "k", url: "u" }), { status: 200 })); });
afterEach(() => vi.unstubAllGlobals());

function form(file: File, folder?: string) { const data = new FormData(); data.append("file", file); if (folder) data.append("folder", folder); return data; }

it("sends photos to the direct route unchanged", async () => {
  const data = form(new File(["p"], "a.jpg", { type: "image/jpeg" }), "cases");
  await postUploadForm(data);
  expect(fetchMock).toHaveBeenCalledWith("/api/uploads/direct", expect.objectContaining({ method: "POST", body: data }));
  expect(m.multipart).not.toHaveBeenCalled();
});

it("sends a video of any size in parts to its folder, answering like the direct route", async () => {
  m.multipart.mockResolvedValue({ key: "cases/u/x.mov", url: "https://cdn/x.mov" });
  const video = new File(["v"], "walk.MOV", { type: "" });
  const response = await postUploadForm(form(video, "cases"));
  expect(fetchMock).not.toHaveBeenCalled();
  expect(m.multipart).toHaveBeenCalledWith(video, "walk.MOV", "video/quicktime", undefined, undefined, "cases");
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ key: "cases/u/x.mov", url: "https://cdn/x.mov" });
});

it("keeps the refusal status and message of a failed video", async () => {
  m.multipart.mockRejectedValue(new UploadHttpError(413, "This video is larger than the 100 MB limit set for this business."));
  const response = await postUploadForm(form(new File(["v"], "walk.mp4", { type: "video/mp4" })));
  expect(response.status).toBe(413);
  expect((await response.json()).error).toMatch(/100 MB limit/);
});
