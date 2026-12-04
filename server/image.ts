export interface ImageMeta {
  mime: 'image/jpeg' | 'image/png' | 'image/webp';
  width: number;
  height: number;
}

/**
 * Identifies an upload by its bytes rather than its declared type and reads the pixel size.
 * Returns null for anything that is not a well-formed JPEG, PNG or WebP header.
 */
export function inspectImage(data: Uint8Array): ImageMeta | null {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const size = (width: number, height: number, mime: ImageMeta['mime']): ImageMeta | null =>
    width > 0 && height > 0 && width <= 20000 && height <= 20000 ? { mime, width, height } : null;

  // JPEG: walk the segments until a start-of-frame marker.
  if (data.length > 4 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    let offset = 2;
    while (offset + 9 < data.length) {
      if (data[offset] !== 0xff) return null;
      const marker = data[offset + 1]!;
      if (marker === 0xff) {
        offset += 1;
        continue;
      }
      // Standalone markers carry no length.
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        offset += 2;
        continue;
      }
      const length = view.getUint16(offset + 2);
      if (length < 2) return null;
      const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (isFrame) return size(view.getUint16(offset + 7), view.getUint16(offset + 5), 'image/jpeg');
      if (marker === 0xda) return null;
      offset += 2 + length;
    }
    return null;
  }

  // PNG: signature followed by the IHDR chunk.
  if (
    data.length >= 24 &&
    view.getUint32(0) === 0x89504e47 &&
    view.getUint32(4) === 0x0d0a1a0a &&
    view.getUint32(12) === 0x49484452
  ) {
    return size(view.getUint32(16), view.getUint32(20), 'image/png');
  }

  // WebP: RIFF container with a VP8, VP8L or VP8X chunk.
  if (data.length >= 30 && view.getUint32(0) === 0x52494646 && view.getUint32(8) === 0x57454250) {
    const chunk = view.getUint32(12);
    if (chunk === 0x56503820) {
      return size(view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff, 'image/webp');
    }
    if (chunk === 0x5650384c && data[20] === 0x2f) {
      const bits = view.getUint32(21, true);
      return size((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1, 'image/webp');
    }
    if (chunk === 0x56503858) {
      const width = 1 + (data[24]! | (data[25]! << 8) | (data[26]! << 16));
      const height = 1 + (data[27]! | (data[28]! << 8) | (data[29]! << 16));
      return size(width, height, 'image/webp');
    }
  }
  return null;
}
