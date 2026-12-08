/**
 * Job-evidence photos chosen from the gallery are sized like camera evidence
 * (1600 px, about 0.6 MB) instead of 2400 px; other uploads keep the general
 * sizing (owner report 2026-12-08: bulk uploads about one photo per second).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ downscale: vi.fn() }));
vi.mock("@/lib/uploads/stamp", async original => ({ ...(await original<typeof import("@/lib/uploads/stamp")>()), downscaleImage: mocks.downscale }));
import { compressImage, EVIDENCE_GALLERY_SIZING, prepareUploadFile } from "@/lib/uploads/compress";

const big = () => new File([new Uint8Array(3 * 1024 * 1024)], "IMG_1.jpg", { type: "image/jpeg" });
beforeEach(() => {
  mocks.downscale.mockReset();
  mocks.downscale.mockResolvedValue(new File([new Uint8Array(10)], "IMG_1.jpg", { type: "image/jpeg" }));
});

describe("evidence gallery sizing", () => {
  it("matches the camera evidence long side", () => {
    expect(EVIDENCE_GALLERY_SIZING).toEqual({ maxDimension: 1600, targetBytes: 0.6 * 1024 * 1024 });
  });
  it("is passed to the scaled decoder for evidence", async () => {
    await prepareUploadFile(big(), null, EVIDENCE_GALLERY_SIZING);
    expect(mocks.downscale).toHaveBeenCalledWith(expect.any(File), EVIDENCE_GALLERY_SIZING);
  });
  it("leaves other uploads at the general 2400 px and 0.8 MB", async () => {
    await compressImage(big());
    expect(mocks.downscale).toHaveBeenCalledWith(expect.any(File), { maxDimension: 2400, targetBytes: 0.8 * 1024 * 1024 });
  });
  it("still skips a photo already under the evidence target", async () => {
    const small = new File([new Uint8Array(500 * 1024)], "small.jpg", { type: "image/jpeg" });
    expect((await compressImage(small, EVIDENCE_GALLERY_SIZING)).skipped).toBe(true);
    expect(mocks.downscale).not.toHaveBeenCalled();
  });
});
