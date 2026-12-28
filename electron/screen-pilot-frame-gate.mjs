// Change detection follows Freefall's FrameGate (app/Sources/FreefallClient/FrameGate.swift),
// Copyright (c) 2026 Freefall contributors, MIT License (third_party/freefall/LICENSE).
export const COLS = 256;
export const ROWS = 160;

/** A COLS x ROWS luma grid sampled at cell centres from 32-bit BGRA pixels. */
export function lumaGrid(pixels, width, height, bytesPerRow) {
  const out = new Uint8Array(COLS * ROWS);
  const xs = Array.from({ length: COLS }, (_, c) => Math.min(width - 1, Math.floor((c * width + width / 2) / COLS)) * 4);
  for (let r = 0; r < ROWS; r++) {
    const row = Math.min(height - 1, Math.floor((r * height + height / 2) / ROWS)) * bytesPerRow;
    for (let c = 0; c < COLS; c++) {
      const o = row + xs[c];
      out[r * COLS + c] = (pixels[o] * 29 + pixels[o + 1] * 150 + pixels[o + 2] * 77) >> 8;
    }
  }
  return out;
}

/** `feed` returns null when nothing changed, else the changed part as [x, y, w, h] in a width x height frame. The baseline
 * moves only when a change is reported, so small changes add up instead of being lost. */
export function createFrameGate({ threshold = 6 } = {}) {
  let last = null;
  return {
    feed(grid, width, height) {
      if (!last || last.length !== grid.length) {
        last = grid;
        return [0, 0, width, height];
      }
      let minC = Infinity, minR = Infinity, maxC = -1, maxR = -1;
      for (let i = 0; i < grid.length; i++) {
        if (Math.abs(grid[i] - last[i]) <= threshold) continue;
        const r = Math.floor(i / COLS), c = i % COLS;
        if (c < minC) minC = c;
        if (c > maxC) maxC = c;
        if (r < minR) minR = r;
        if (r > maxR) maxR = r;
      }
      if (maxC < 0) return null;
      last = grid;
      const cw = width / COLS, rh = height / ROWS;
      const x = Math.floor(minC * cw), y = Math.floor(minR * rh);
      return [x, y, Math.floor((maxC + 1) * cw) - x, Math.floor((maxR + 1) * rh) - y];
    },
    reset() { last = null; },
  };
}
