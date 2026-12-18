// @vitest-environment node
/**
 * Layers that keep a 100+ photo batch from crashing a phone (2026-12-18):
 * photo sizes read from the header (no full-size decode), a throttled
 * device-status refresh, and narrower photo lanes on low-memory phones.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { displaySize, parseImageSize, readImageSize } from "@/lib/uploads/image-size";
import { throttleRefresh } from "@/lib/cleaner/throttle";

function bytes(values: number[]): DataView {
  return new DataView(new Uint8Array(values).buffer);
}
const u16 = (value: number) => [(value >> 8) & 0xff, value & 0xff];
const u32 = (value: number) => [(value >>> 24) & 0xff, (value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
const text = (value: string) => Array.from(value).map((char) => char.charCodeAt(0));

function jpeg(width: number, height: number, orientation?: number): number[] {
  const app1: number[] = [];
  if (orientation) {
    // "Exif\0\0" + big-endian TIFF header + one IFD entry (0x0112, SHORT, 1, value).
    const tiff = [...text("MM"), 0, 42, ...u32(8), ...u16(1), ...u16(0x0112), ...u16(3), ...u32(1), ...u16(orientation), 0, 0, ...u32(0)];
    const body = [...text("Exif"), 0, 0, ...tiff];
    app1.push(0xff, 0xe1, ...u16(body.length + 2), ...body);
  }
  const app0 = [0xff, 0xe0, ...u16(16), ...text("JFIF"), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0];
  const dqt = [0xff, 0xdb, ...u16(4), 0, 0];
  const sof = [0xff, 0xc2, ...u16(17), 8, ...u16(height), ...u16(width), 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1];
  return [0xff, 0xd8, ...app0, ...app1, ...dqt, ...sof, 0xff, 0xda, 0, 2];
}

describe("photo size from the file header", () => {
  it("reads a JPEG frame and its EXIF orientation", () => {
    expect(parseImageSize(bytes(jpeg(8064, 6048)))).toEqual({ width: 8064, height: 6048, orientation: null });
    const rotated = parseImageSize(bytes(jpeg(4032, 3024, 6)))!;
    expect(rotated.orientation).toBe(6);
    expect(displaySize(rotated)).toEqual({ width: 3024, height: 4032 });
  });

  it("reads PNG, GIF and WebP headers", () => {
    const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...u32(13), ...text("IHDR"), ...u32(1920), ...u32(1080), 8, 6, 0, 0, 0];
    expect(parseImageSize(bytes(png))).toMatchObject({ width: 1920, height: 1080 });
    const gif = [...text("GIF89a"), 0x40, 0x01, 0xf0, 0x00, 0, 0, 0];
    expect(parseImageSize(bytes(gif))).toMatchObject({ width: 320, height: 240 });
    const webp = [...text("RIFF"), 0, 0, 0, 0, ...text("WEBP"), ...text("VP8X"), 10, 0, 0, 0, 0, 0, 0, 0, 0xff, 0x0f, 0x00, 0x3f, 0x0b, 0x00];
    expect(parseImageSize(bytes(webp))).toMatchObject({ width: 4096, height: 2880 });
  });

  it("reads the largest ispe in a HEIC file", () => {
    const ispe = (w: number, h: number) => [...u32(20), ...text("ispe"), 0, 0, 0, 0, ...u32(w), ...u32(h)];
    const heic = [...u32(24), ...text("ftyp"), ...text("heic"), 0, 0, 0, 0, ...text("mif1heic"), ...ispe(512, 512), ...ispe(4032, 3024)];
    expect(parseImageSize(bytes(heic))).toMatchObject({ width: 4032, height: 3024, orientation: null });
  });

  it("returns null for anything unreadable, so the caller decodes the old way", async () => {
    expect(parseImageSize(bytes(text("not an image at all")))).toBeNull();
    expect(parseImageSize(bytes([0xff, 0xd8, 0xff, 0xda, 0, 2]))).toBeNull();
    expect(parseImageSize(bytes([]))).toBeNull();
    expect(await readImageSize(new Blob([new Uint8Array(jpeg(1600, 1200))]))).toMatchObject({ width: 1600, height: 1200 });
  });
});

describe("throttled device status refresh", () => {
  afterEach(() => vi.useRealTimers());

  it("runs at once, then collapses a burst into one trailing run per window", () => {
    vi.useFakeTimers();
    const refresh = vi.fn();
    const throttled = throttleRefresh(refresh, 1000);
    throttled.run();
    expect(refresh).toHaveBeenCalledTimes(1);
    for (let index = 0; index < 900; index++) throttled.run();
    expect(refresh).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1000);
    expect(refresh).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(5000);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("cancel stops a pending run", () => {
    vi.useFakeTimers();
    const refresh = vi.fn();
    const throttled = throttleRefresh(refresh, 1000);
    throttled.run();
    throttled.run();
    throttled.cancel();
    vi.advanceTimersByTime(2000);
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});
