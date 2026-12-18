/**
 * Read a photo's width and height from its file header, without decoding it
 * (2026-12-18).
 *
 * Why: the only other way to learn a photo's size in the browser is to decode
 * it, and decoding a 12–48MP phone photo at full size costs 48–190MB of memory.
 * Doing that for each of 114 photos (four at a time) is what got the cleaner's
 * page discarded mid-batch. With the size from the header, the browser can
 * decode straight to the size we draw.
 *
 * Reads at most the first 512KB. Supports JPEG (with EXIF orientation), PNG,
 * GIF, WebP and HEIC/HEIF/AVIF (`ispe`; rotation is not read, so callers must
 * stay safe if width and height are swapped). Anything else, or a damaged
 * header, returns null and the caller decodes the old way.
 */

export type ImageHeaderSize = {
  width: number;
  height: number;
  /** EXIF orientation 1–8 when known (JPEG only); 5–8 mean width and height display swapped. */
  orientation: number | null;
};

const HEADER_BYTES = 512 * 1024;

export async function readImageSize(blob: Blob): Promise<ImageHeaderSize | null> {
  try {
    const buffer = await readBytes(blob.slice(0, HEADER_BYTES));
    return parseImageSize(new DataView(buffer));
  } catch {
    return null;
  }
}

/** Blob.arrayBuffer where the browser has it; FileReader on older Safari. */
function readBytes(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === "function") return blob.arrayBuffer();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error ?? new Error("Could not read the file header."));
    reader.readAsArrayBuffer(blob);
  });
}

/** PURE: parse a header already in memory. Exported for tests. */
export function parseImageSize(view: DataView): ImageHeaderSize | null {
  const size = parseJpeg(view) ?? parsePng(view) ?? parseGif(view) ?? parseWebp(view) ?? parseIsoBmff(view);
  if (!size) return null;
  if (!Number.isFinite(size.width) || !Number.isFinite(size.height) || size.width <= 0 || size.height <= 0) return null;
  if (size.width > 100_000 || size.height > 100_000) return null;
  return size;
}

/** The displayed size: orientations 5–8 rotate the picture a quarter turn. */
export function displaySize(size: ImageHeaderSize): { width: number; height: number } {
  return size.orientation !== null && size.orientation >= 5 && size.orientation <= 8
    ? { width: size.height, height: size.width }
    : { width: size.width, height: size.height };
}

function ascii(view: DataView, offset: number, length: number): string {
  if (offset + length > view.byteLength) return "";
  let out = "";
  for (let index = 0; index < length; index++) out += String.fromCharCode(view.getUint8(offset + index));
  return out;
}

function parseJpeg(view: DataView): ImageHeaderSize | null {
  if (view.byteLength < 4 || view.getUint16(0) !== 0xffd8) return null;
  let offset = 2;
  let orientation: number | null = null;
  while (offset + 4 <= view.byteLength) {
    if (view.getUint8(offset) !== 0xff) return null;
    const marker = view.getUint8(offset + 1);
    // Fill bytes and markers without a length.
    if (marker === 0xff) { offset += 1; continue; }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { offset += 2; continue; }
    if (marker === 0xd9 || marker === 0xda) return null;
    const length = view.getUint16(offset + 2);
    if (length < 2) return null;
    if (marker === 0xe1 && orientation === null) orientation = readExifOrientation(view, offset + 4, length - 2);
    const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isFrame) {
      if (offset + 9 > view.byteLength) return null;
      return { height: view.getUint16(offset + 5), width: view.getUint16(offset + 7), orientation };
    }
    offset += 2 + length;
  }
  return null;
}

function readExifOrientation(view: DataView, start: number, length: number): number | null {
  if (ascii(view, start, 4) !== "Exif" || start + length > view.byteLength) return null;
  const tiff = start + 6;
  const order = ascii(view, tiff, 2);
  if (order !== "II" && order !== "MM") return null;
  const little = order === "II";
  if (tiff + 8 > view.byteLength) return null;
  const ifd = tiff + view.getUint32(tiff + 4, little);
  if (ifd + 2 > view.byteLength) return null;
  const entries = view.getUint16(ifd, little);
  for (let index = 0; index < entries; index++) {
    const entry = ifd + 2 + index * 12;
    if (entry + 12 > view.byteLength) return null;
    if (view.getUint16(entry, little) === 0x0112) {
      const value = view.getUint16(entry + 8, little);
      return value >= 1 && value <= 8 ? value : null;
    }
  }
  return null;
}

function parsePng(view: DataView): ImageHeaderSize | null {
  if (view.byteLength < 24 || view.getUint32(0) !== 0x89504e47 || ascii(view, 12, 4) !== "IHDR") return null;
  return { width: view.getUint32(16), height: view.getUint32(20), orientation: null };
}

function parseGif(view: DataView): ImageHeaderSize | null {
  const signature = ascii(view, 0, 6);
  if (signature !== "GIF87a" && signature !== "GIF89a") return null;
  return { width: view.getUint16(6, true), height: view.getUint16(8, true), orientation: null };
}

function parseWebp(view: DataView): ImageHeaderSize | null {
  if (ascii(view, 0, 4) !== "RIFF" || ascii(view, 8, 4) !== "WEBP" || view.byteLength < 30) return null;
  const chunk = ascii(view, 12, 4);
  if (chunk === "VP8 ") {
    return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff, orientation: null };
  }
  if (chunk === "VP8L") {
    const bits = view.getUint32(21, true);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1, orientation: null };
  }
  if (chunk === "VP8X") {
    const width = 1 + (view.getUint8(24) | (view.getUint8(25) << 8) | (view.getUint8(26) << 16));
    const height = 1 + (view.getUint8(27) | (view.getUint8(28) << 8) | (view.getUint8(29) << 16));
    return { width, height, orientation: null };
  }
  return null;
}

/** HEIC, HEIF and AVIF: the largest `ispe` (image spatial extent) property is the main picture. */
function parseIsoBmff(view: DataView): ImageHeaderSize | null {
  if (ascii(view, 4, 4) !== "ftyp") return null;
  let best: { width: number; height: number } | null = null;
  for (let offset = 8; offset + 16 <= view.byteLength; offset++) {
    if (view.getUint8(offset) !== 0x69 || ascii(view, offset, 4) !== "ispe") continue;
    const width = view.getUint32(offset + 8);
    const height = view.getUint32(offset + 12);
    if (width > 0 && height > 0 && (!best || width * height > best.width * best.height)) best = { width, height };
  }
  return best ? { ...best, orientation: null } : null;
}
