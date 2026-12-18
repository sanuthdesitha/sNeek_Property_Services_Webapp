/**
 * A photo is decoded once, straight at the working size (2026-12-18). The old
 * probe decoded every photo at full resolution first (48–190MB each), which is
 * what discarded the page during a 114-photo batch.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { downscaleImage } from "@/lib/uploads/stamp";

const u16 = (value: number) => [(value >> 8) & 0xff, value & 0xff];

function jpegFile(width: number, height: number): File {
  const sof = [0xff, 0xc0, ...u16(17), 8, ...u16(height), ...u16(width), 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1];
  return new File([new Uint8Array([0xff, 0xd8, ...sof, 0xff, 0xda, 0, 2])], "IMG_1.jpg", { type: "image/jpeg" });
}

function fakeCanvas() {
  const context = { drawImage: vi.fn() };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as never);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (this: HTMLCanvasElement, callback: BlobCallback) {
    callback(new Blob([new Uint8Array(1000)], { type: "image/jpeg" }));
  });
  return context;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("decode at the working size", () => {
  it("decodes a 48MP landscape photo once, at 2400 wide", async () => {
    fakeCanvas();
    const decode = vi.fn().mockResolvedValue({ width: 2400, height: 1800, close: vi.fn() });
    vi.stubGlobal("createImageBitmap", decode);
    const out = await downscaleImage(jpegFile(8000, 6000));
    expect(decode).toHaveBeenCalledOnce();
    expect(decode.mock.calls[0][1]).toEqual({ resizeWidth: 2400, resizeQuality: "high" });
    expect(out.type).toBe("image/jpeg");
  });

  it("scales a portrait photo by its height", async () => {
    fakeCanvas();
    const decode = vi.fn().mockResolvedValue({ width: 1200, height: 1600, close: vi.fn() });
    vi.stubGlobal("createImageBitmap", decode);
    await downscaleImage(jpegFile(3000, 4000), { maxDimension: 1600 });
    expect(decode).toHaveBeenCalledOnce();
    expect(decode.mock.calls[0][1]).toEqual({ resizeHeight: 1600, resizeQuality: "high" });
  });

  it("decodes a small photo once without resizing", async () => {
    fakeCanvas();
    const decode = vi.fn().mockResolvedValue({ width: 800, height: 600, close: vi.fn() });
    vi.stubGlobal("createImageBitmap", decode);
    await downscaleImage(jpegFile(800, 600));
    expect(decode).toHaveBeenCalledOnce();
    expect(decode.mock.calls[0]).toHaveLength(1);
  });

  it("releases the decoded bitmap and the canvas pixels", async () => {
    fakeCanvas();
    const close = vi.fn();
    vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue({ width: 2400, height: 1800, close }));
    const created: HTMLCanvasElement[] = [];
    const make = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation(((tag: string) => {
      const element = make(tag);
      if (tag === "canvas") created.push(element as HTMLCanvasElement);
      return element;
    }) as typeof document.createElement);
    await downscaleImage(jpegFile(8000, 6000));
    expect(close).toHaveBeenCalledOnce();
    expect(created.length).toBeGreaterThan(0);
    expect(created.every((canvas) => canvas.width === 0 && canvas.height === 0)).toBe(true);
  });
});
