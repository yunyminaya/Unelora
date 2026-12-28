import { inflateSync } from "node:zlib";
import { lumaGrid } from "../electron/screen-pilot-frame-gate.mjs";

/** The pilot's picture reader for a smoke run outside Electron: the PNG passes through as is, and its luma grid comes from
 * decoding it here. Only 8-bit RGB and RGBA without interlacing, which is what cua-driver writes. */
export const pngPictures = {
  read(png) {
    let width = 0, height = 0, bpp = 0;
    const packed = [];
    for (let at = 8; at < png.length;) {
      const size = png.readUInt32BE(at), type = png.toString("ascii", at + 4, at + 8), data = png.subarray(at + 8, at + 8 + size);
      if (type === "IHDR") {
        width = data.readUInt32BE(0); height = data.readUInt32BE(4);
        if (data[8] !== 8 || ![2, 6].includes(data[9]) || data[12] !== 0) throw new Error("smoke reads only 8-bit RGB(A) PNG");
        bpp = data[9] === 6 ? 4 : 3;
      } else if (type === "IDAT") packed.push(data);
      else if (type === "IEND") break;
      at += 12 + size;
    }
    const raw = inflateSync(Buffer.concat(packed)), stride = width * bpp, bgra = Buffer.alloc(width * height * 4);
    let above = Buffer.alloc(stride);
    for (let y = 0; y < height; y++) {
      const filter = raw[y * (stride + 1)];
      const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
      for (let x = 0; x < stride; x++) {
        const a = x >= bpp ? line[x - bpp] : 0, b = above[x], c = x >= bpp ? above[x - bpp] : 0;
        const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
        const guess = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filter];
        line[x] = (line[x] + guess) & 255;
      }
      for (let x = 0; x < width; x++) {
        const o = (y * width + x) * 4;
        bgra[o] = line[x * bpp + 2]; bgra[o + 1] = line[x * bpp + 1]; bgra[o + 2] = line[x * bpp]; bgra[o + 3] = 255;
      }
      above = line;
    }
    return { jpeg: png, width, height, grid: lumaGrid(bgra, width, height, width * 4) };
  },
};
