import { deflateSync, inflateSync } from "node:zlib";
import type { BrowserVisualRegion } from "./browser-types.js";
import { MAX_VISUAL_EDGE, MAX_VISUAL_IMAGE_BYTES } from "./browser-visual-format.js";

/** Pure-Node lossless PNG decoder/encoder and pixel/layout region differ (zero external deps). */
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const MAX_PIXEL_AREA = 25_000_000;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/** Decode an 8-bit non-interlaced PNG buffer into tightly packed RGBA bytes. */
export function decodePng(bytes: Buffer): { width: number; height: number; data: Uint8Array } {
  if (!Buffer.isBuffer(bytes) || bytes.length < 33 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error("Invalid PNG image signature.");
  }
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = -1;
  let interlace = 0;
  let sawIhdr = false;
  let sawIend = false;
  const idatChunks: Buffer[] = [];

  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    if (offset + 12 + length > bytes.length) {
      throw new Error("Truncated PNG chunk.");
    }
    const type = bytes.toString("ascii", offset + 4, offset + 8);
    const chunkData = bytes.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;

    if (type === "IHDR") {
      if (length !== 13 || sawIhdr) throw new Error("Invalid PNG IHDR chunk.");
      sawIhdr = true;
      width = chunkData.readUInt32BE(0);
      height = chunkData.readUInt32BE(4);
      bitDepth = chunkData[8];
      colorType = chunkData[9];
      const compression = chunkData[10];
      const filter = chunkData[11];
      interlace = chunkData[12];
      if (width < 1 || height < 1 || width > MAX_VISUAL_EDGE || height > MAX_VISUAL_EDGE) {
        throw new Error(`PNG dimensions ${width}×${height} exceed supported bounds.`);
      }
      if (width * height > MAX_PIXEL_AREA) {
        throw new Error(`PNG pixel area ${width * height} exceeds maximum ${MAX_PIXEL_AREA}.`);
      }
      if (bitDepth !== 8 || compression !== 0 || filter !== 0 || interlace !== 0) {
        throw new Error("Unsupported PNG format (expected 8-bit non-interlaced PNG).");
      }
      if (colorType !== 0 && colorType !== 2 && colorType !== 4 && colorType !== 6) {
        throw new Error(`Unsupported PNG color type ${colorType}.`);
      }
    } else if (type === "IDAT") {
      if (!sawIhdr) throw new Error("PNG IDAT appeared before IHDR.");
      idatChunks.push(chunkData);
    } else if (type === "IEND") {
      sawIend = true;
      break;
    }
  }

  if (!sawIhdr || !sawIend || !idatChunks.length) {
    throw new Error("Incomplete PNG image data.");
  }

  const channels = colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 4 ? 2 : 4;
  const stride = width * channels;
  const expectedInflated = height * (1 + stride);
  const inflated = inflateSync(Buffer.concat(idatChunks), { maxOutputLength: expectedInflated });
  if (inflated.length !== expectedInflated) {
    throw new Error("Decompressed PNG stream size mismatch.");
  }

  const raw = new Uint8Array(height * stride);
  for (let y = 0; y < height; y += 1) {
    const filterType = inflated[y * (1 + stride)];
    const srcRow = y * (1 + stride) + 1;
    const dstRow = y * stride;
    const prevRow = (y - 1) * stride;
    for (let x = 0; x < stride; x += 1) {
      const rawByte = inflated[srcRow + x];
      const a = x >= channels ? raw[dstRow + x - channels] : 0;
      const b = y > 0 ? raw[prevRow + x] : 0;
      const c = y > 0 && x >= channels ? raw[prevRow + x - channels] : 0;
      let val: number;
      switch (filterType) {
        case 0:
          val = rawByte;
          break;
        case 1:
          val = rawByte + a;
          break;
        case 2:
          val = rawByte + b;
          break;
        case 3:
          val = rawByte + ((a + b) >>> 1);
          break;
        case 4:
          val = rawByte + paethPredictor(a, b, c);
          break;
        default:
          throw new Error(`Unsupported PNG filter type ${filterType}.`);
      }
      raw[dstRow + x] = val & 0xff;
    }
  }

  if (channels === 4) {
    return { width, height, data: raw };
  }

  const rgba = new Uint8Array(width * height * 4);
  const pixels = width * height;
  for (let i = 0; i < pixels; i += 1) {
    const out = i * 4;
    const inp = i * channels;
    if (channels === 3) {
      rgba[out] = raw[inp];
      rgba[out + 1] = raw[inp + 1];
      rgba[out + 2] = raw[inp + 2];
      rgba[out + 3] = 255;
    } else if (channels === 2) {
      const g = raw[inp];
      rgba[out] = g;
      rgba[out + 1] = g;
      rgba[out + 2] = g;
      rgba[out + 3] = raw[inp + 1];
    } else {
      const g = raw[inp];
      rgba[out] = g;
      rgba[out + 1] = g;
      rgba[out + 2] = g;
      rgba[out + 3] = 255;
    }
  }
  return { width, height, data: rgba };
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const buf = Buffer.allocUnsafe(12 + data.length);
  buf.writeUInt32BE(data.length, 0);
  buf.write(type, 4, 4, "ascii");
  Buffer.from(data.buffer, data.byteOffset, data.byteLength).copy(buf, 8);
  const crc = crc32(buf.subarray(4, 8 + data.length));
  buf.writeUInt32BE(crc, 8 + data.length);
  return buf;
}

/** Encode RGBA bytes as an 8-bit non-interlaced PNG buffer. */
export function encodePng(width: number, height: number, rgba: Uint8Array): Buffer {
  if (!(Number.isInteger(width) && Number.isInteger(height) && width >= 1 && height >= 1 && width <= MAX_VISUAL_EDGE && height <= MAX_VISUAL_EDGE)) {
    throw new Error("Invalid PNG dimensions.");
  }
  const stride = width * 4;
  if (rgba.length !== height * stride) {
    throw new Error("RGBA pixel buffer size does not match dimensions.");
  }
  const scanlines = Buffer.allocUnsafe(height * (1 + stride));
  for (let y = 0; y < height; y += 1) {
    const dst = y * (1 + stride);
    scanlines[dst] = 0;
    const src = y * stride;
    Buffer.from(rgba.buffer, rgba.byteOffset + src, stride).copy(scanlines, dst + 1);
  }
  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const compressed = deflateSync(scanlines, { level: 6 });
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", compressed),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

export type PngCompareResult = {
  width: number;
  height: number;
  dimensionsChanged: boolean;
  totalPixels: number;
  changedPixels: number;
  diffPercent: number;
  changedRegions: BrowserVisualRegion[];
  diffPng?: Buffer;
};

/** Compute pixel diffs, merged changed bounding boxes, and an optional PNG heatmap. */
export function comparePngBuffers(
  beforePng: Buffer,
  afterPng: Buffer,
  options: { channelThreshold?: number; tileSize?: number; maxRegions?: number } = {},
): PngCompareResult {
  const before = decodePng(beforePng);
  const after = decodePng(afterPng);
  const channelThreshold = options.channelThreshold ?? 16;
  const tileSize = Math.max(4, options.tileSize ?? 16);
  const maxRegions = Math.max(1, options.maxRegions ?? 8);

  const width = Math.max(before.width, after.width);
  const height = Math.max(before.height, after.height);
  if (width * height > MAX_PIXEL_AREA) {
    throw new Error(`Combined comparison area ${width}×${height} exceeds maximum.`);
  }
  const minWidth = Math.min(before.width, after.width);
  const minHeight = Math.min(before.height, after.height);
  const dimensionsChanged = before.width !== after.width || before.height !== after.height;
  const totalPixels = width * height;

  const cols = Math.ceil(width / tileSize);
  const rows = Math.ceil(height / tileSize);
  const tileChanged = new Uint32Array(cols * rows);
  const diffFlags = new Uint8Array(totalPixels);

  let changedPixels = 0;
  for (let y = 0; y < minHeight; y += 1) {
    const bRow = y * before.width * 4;
    const aRow = y * after.width * 4;
    const tileRow = Math.floor(y / tileSize) * cols;
    const flagRow = y * width;
    for (let x = 0; x < minWidth; x += 1) {
      const bi = bRow + x * 4;
      const ai = aRow + x * 4;
      const dr = Math.abs(before.data[bi] - after.data[ai]);
      const dg = Math.abs(before.data[bi + 1] - after.data[ai + 1]);
      const db = Math.abs(before.data[bi + 2] - after.data[ai + 2]);
      const da = Math.abs(before.data[bi + 3] - after.data[ai + 3]);
      if (dr > channelThreshold || dg > channelThreshold || db > channelThreshold || da > channelThreshold) {
        diffFlags[flagRow + x] = 1;
        changedPixels += 1;
        tileChanged[tileRow + Math.floor(x / tileSize)] += 1;
      }
    }
  }

  if (dimensionsChanged) {
    for (let y = 0; y < height; y += 1) {
      const tileRow = Math.floor(y / tileSize) * cols;
      const flagRow = y * width;
      for (let x = 0; x < width; x += 1) {
        if (x < minWidth && y < minHeight) continue;
        diffFlags[flagRow + x] = 2;
        changedPixels += 1;
        tileChanged[tileRow + Math.floor(x / tileSize)] += 1;
      }
    }
  }

  const visited = new Uint8Array(cols * rows);
  const regions: BrowserVisualRegion[] = [];
  const queue: number[] = [];

  for (let idx = 0; idx < tileChanged.length; idx += 1) {
    if (!tileChanged[idx] || visited[idx]) continue;
    visited[idx] = 1;
    queue.length = 0;
    queue.push(idx);
    let minCol = cols;
    let maxCol = -1;
    let minRow = rows;
    let maxRow = -1;
    let regionPixels = 0;

    for (let head = 0; head < queue.length; head += 1) {
      const cur = queue[head];
      const r = Math.floor(cur / cols);
      const c = cur % cols;
      if (c < minCol) minCol = c;
      if (c > maxCol) maxCol = c;
      if (r < minRow) minRow = r;
      if (r > maxRow) maxRow = r;
      regionPixels += tileChanged[cur];

      const neighbors = [
        r > 0 ? cur - cols : -1,
        r + 1 < rows ? cur + cols : -1,
        c > 0 ? cur - 1 : -1,
        c + 1 < cols ? cur + 1 : -1,
      ];
      for (const next of neighbors) {
        if (next >= 0 && tileChanged[next] > 0 && !visited[next]) {
          visited[next] = 1;
          queue.push(next);
        }
      }
    }

    const x0 = minCol * tileSize;
    const y0 = minRow * tileSize;
    const x1 = Math.min(width, (maxCol + 1) * tileSize);
    const y1 = Math.min(height, (maxRow + 1) * tileSize);
    regions.push({
      x: x0,
      y: y0,
      width: x1 - x0,
      height: y1 - y0,
      changedPixels: regionPixels,
    });
  }

  regions.sort((a, b) => b.changedPixels - a.changedPixels);
  const changedRegions = regions.slice(0, maxRegions);
  const diffPercent = totalPixels > 0 ? Number(((changedPixels / totalPixels) * 100).toFixed(2)) : 0;

  let diffPng: Buffer | undefined;
  if (changedPixels > 0 || dimensionsChanged) {
    const out = new Uint8Array(totalPixels * 4);
    for (let y = 0; y < height; y += 1) {
      const flagRow = y * width;
      for (let x = 0; x < width; x += 1) {
        const flag = diffFlags[flagRow + x];
        const oi = (flagRow + x) * 4;
        if (flag === 1) {
          out[oi] = 239;
          out[oi + 1] = 68;
          out[oi + 2] = 68;
          out[oi + 3] = 255;
        } else if (flag === 2) {
          out[oi] = 245;
          out[oi + 1] = 158;
          out[oi + 2] = 11;
          out[oi + 3] = 255;
        } else {
          const inAfter = x < after.width && y < after.height;
          const src = inAfter ? after.data : before.data;
          const sw = inAfter ? after.width : before.width;
          const si = (y * sw + x) * 4;
          const lum = Math.round((0.299 * src[si] + 0.587 * src[si + 1] + 0.114 * src[si + 2]) * 0.35);
          out[oi] = lum;
          out[oi + 1] = lum;
          out[oi + 2] = lum;
          out[oi + 3] = 255;
        }
      }
    }
    const candidate = encodePng(width, height, out);
    if (candidate.length <= MAX_VISUAL_IMAGE_BYTES) {
      diffPng = candidate;
    }
  }

  return {
    width,
    height,
    dimensionsChanged,
    totalPixels,
    changedPixels,
    diffPercent,
    changedRegions,
    ...(diffPng ? { diffPng } : {}),
  };
}
