import assert from "node:assert/strict";
import { test } from "node:test";
import { COLS, ROWS, createFrameGate, lumaGrid } from "./screen-pilot-frame-gate.mjs";

const flat = (value = 40, patch) => {
  const grid = new Uint8Array(COLS * ROWS).fill(value);
  if (patch) for (let r = patch.y; r < patch.y + patch.size; r++) for (let c = patch.x; c < patch.x + patch.size; c++) grid[r * COLS + c] = patch.value;
  return grid;
};

test("the first frame counts as all changed", () => {
  assert.deepEqual(createFrameGate().feed(flat(), 1280, 800), [0, 0, 1280, 800]);
});

test("the same frame is not a change", () => {
  const gate = createFrameGate();
  gate.feed(flat(), 1280, 800);
  assert.equal(gate.feed(flat(), 1280, 800), null);
});

test("a new thing is found where it is", () => {
  const gate = createFrameGate();
  gate.feed(flat(), 1280, 800);
  assert.deepEqual(gate.feed(flat(40, { x: 100, y: 50, size: 4, value: 255 }), 1280, 800), [500, 250, 20, 20]);
});

test("a change of light within the threshold is not a change", () => {
  const gate = createFrameGate();
  gate.feed(flat(40), 1280, 800);
  assert.equal(gate.feed(flat(46), 1280, 800), null);
});

test("unreported changes add up against the baseline", () => {
  const gate = createFrameGate();
  gate.feed(flat(40), 1280, 800);
  assert.equal(gate.feed(flat(44), 1280, 800), null);
  assert.notEqual(gate.feed(flat(48), 1280, 800), null);
});

test("reads luma from BGRA pixels at cell centres", () => {
  const width = 512, height = 320, bytesPerRow = width * 4;
  const pixels = new Uint8Array(bytesPerRow * height);
  for (let i = 0; i < pixels.length; i += 4) { pixels[i] = 0; pixels[i + 1] = 255; pixels[i + 2] = 0; pixels[i + 3] = 255; }
  const grid = lumaGrid(pixels, width, height, bytesPerRow);
  assert.equal(grid.length, COLS * ROWS);
  assert.ok(grid.every((v) => v === (255 * 150) >> 8));
});
