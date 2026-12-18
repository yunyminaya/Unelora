import { COLS, ROWS, lumaGrid } from "./screen-pilot-frame-gate.mjs";

const JPEG_QUALITY = 70;

/** A window capture (PNG) as the JPEG the bot sees and the small luma grid that tells a change, decoded once. */
export const pilotPictures = (nativeImage) => ({
  read(png) {
    const image = nativeImage.createFromBuffer(png);
    const { width, height } = image.getSize();
    const small = image.resize({ width: COLS, height: ROWS, quality: "good" });
    return { jpeg: image.toJPEG(JPEG_QUALITY), width, height, grid: lumaGrid(small.toBitmap(), COLS, ROWS, COLS * 4) };
  },
});
