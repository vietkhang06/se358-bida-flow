const MAX_SIDE = 4096;
const MAX_PIXELS = 4096 * 4096;

function dimensionsValid(width: number, height: number) {
  return width > 0 && height > 0 && width <= MAX_SIDE && height <= MAX_SIDE && width * height <= MAX_PIXELS;
}

function pngCrc(bytes: Uint8Array, from: number, to: number) {
  let crc = 0xffffffff;
  for (let index = from; index < to; index++) {
    crc ^= bytes[index];
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngValid(bytes: Uint8Array, view: DataView) {
  if (bytes.length < 45 || ![137, 80, 78, 71, 13, 10, 26, 10].every((byte, i) => bytes[i] === byte)) return false;
  let offset = 8;
  let imageData = false;
  let header = false;
  while (offset + 12 <= bytes.length) {
    const length = view.getUint32(offset);
    if (length > bytes.length - offset - 12) return false;
    const name = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    if (pngCrc(bytes, offset + 4, offset + 8 + length) !== view.getUint32(offset + 8 + length)) return false;
    if (!header) {
      if (name !== "IHDR" || length !== 13 || !dimensionsValid(view.getUint32(offset + 8), view.getUint32(offset + 12))) return false;
      header = true;
    }
    if (name === "IDAT") imageData = true;
    offset += length + 12;
    if (name === "IEND") return imageData && length === 0 && offset === bytes.length;
  }
  return false;
}

function jpegValid(bytes: Uint8Array, view: DataView) {
  if (bytes.length < 16 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes.at(-2) !== 0xff || bytes.at(-1) !== 0xd9) return false;
  let offset = 2;
  let frame = false;
  while (offset + 4 <= bytes.length - 2) {
    if (bytes[offset] !== 0xff) return false;
    while (offset < bytes.length - 2 && bytes[offset] === 0xff) offset++;
    if (offset + 2 > bytes.length - 2) return false;
    const marker = bytes[offset++];
    if (marker === 0xda) return frame && view.getUint16(offset) >= 2 && offset + view.getUint16(offset) <= bytes.length - 2;
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x00) return false;
    const length = view.getUint16(offset);
    if (length < 2 || offset + length > bytes.length - 2) return false;
    if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
      if (length < 7 || !dimensionsValid(view.getUint16(offset + 3), view.getUint16(offset + 1))) return false;
      frame = true;
    }
    offset += length;
  }
  return false;
}

function webpValid(bytes: Uint8Array, view: DataView) {
  if (bytes.length < 30 || String.fromCharCode(...bytes.subarray(0, 4)) !== "RIFF" || String.fromCharCode(...bytes.subarray(8, 12)) !== "WEBP" || view.getUint32(4, true) !== bytes.length - 8) return false;
  let offset = 12;
  let image = false;
  let imageData = false;
  while (offset + 8 <= bytes.length) {
    const name = String.fromCharCode(...bytes.subarray(offset, offset + 4));
    const length = view.getUint32(offset + 4, true);
    if (length > bytes.length - offset - 8) return false;
    if (name === "VP8 " && length >= 10) {
      const start = offset + 8;
      if (bytes[start + 3] !== 0x9d || bytes[start + 4] !== 0x01 || bytes[start + 5] !== 0x2a) return false;
      image = dimensionsValid(view.getUint16(start + 6, true) & 0x3fff, view.getUint16(start + 8, true) & 0x3fff);
      imageData = true;
    } else if (name === "VP8L" && length >= 5) {
      const start = offset + 8;
      if (bytes[start] !== 0x2f) return false;
      const bits = view.getUint32(start + 1, true);
      image = dimensionsValid((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
      imageData = true;
    } else if (name === "VP8X" && length >= 10) {
      const start = offset + 8;
      image = dimensionsValid(1 + bytes[start + 4] + (bytes[start + 5] << 8) + (bytes[start + 6] << 16), 1 + bytes[start + 7] + (bytes[start + 8] << 8) + (bytes[start + 9] << 16));
    }
    offset += 8 + length + (length & 1);
  }
  return image && imageData && offset === bytes.length;
}

export function isValidAvatarImage(bytes: Uint8Array, mediaType: string): boolean {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (mediaType === "image/png") return pngValid(bytes, view);
  if (mediaType === "image/jpeg") return jpegValid(bytes, view);
  if (mediaType === "image/webp") return webpValid(bytes, view);
  return false;
}
