import assert from "node:assert/strict";
import { test } from "node:test";
import { COLS, ROWS } from "./screen-pilot-frame-gate.mjs";
import { pilotPictures } from "./screen-pilot-picture.mjs";

test("a capture becomes a 70% JPEG of its full size and a grid made from a 256x160 copy", () => {
  const seen = [];
  const fake = {
    createFromBuffer: (png) => ({
      getSize: () => ({ width: 1280, height: 800 }),
      toJPEG: (quality) => { seen.push(["jpeg", quality, png.toString()]); return Buffer.from([0xff, 0xd8]); },
      resize: (size) => { seen.push(["resize", size.width, size.height]); return { toBitmap: () => new Uint8Array(size.width * size.height * 4).fill(255) }; },
    }),
  };
  const out = pilotPictures(fake).read(Buffer.from("png"));
  assert.deepEqual([out.width, out.height, out.grid.length, out.grid[0]], [1280, 800, COLS * ROWS, 255]);
  assert.deepEqual(seen, [["resize", COLS, ROWS], ["jpeg", 70, "png"]]);
});
