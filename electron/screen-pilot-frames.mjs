// Change-gated, heartbeat-paced capture follows Freefall's screen stream (app/Sources/FreefallClient/Capture.swift),
// Copyright (c) 2026 Freefall contributors, MIT License (third_party/freefall/LICENSE).
import { createFrameGate } from "./screen-pilot-frame-gate.mjs";

const sameWindow = (a, b) => a && b && a.pid === b.pid && a.window_id === b.window_id;

/** Keeps the newest frame of the window in front. `capture()` returns `{ jpeg, width, height, window, elements }`;
 * `toGrid(shot)` its luma grid. A frame is kept when it changed, when the window in front changed, or once per heartbeat. */
export function createFrameRing({ capture, toGrid, fps = 4, heartbeatMs = 2000, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const gate = createFrameGate();
  const waiters = new Set();
  let newest = null;
  let seq = 0;
  let running = false;

  async function tick() {
    const shot = await capture();
    const moved = !sameWindow(shot.window, newest?.window);
    if (moved) gate.reset();
    const changed = gate.feed(toGrid(shot), shot.width, shot.height) !== null;
    if (!changed && !moved && newest && now() - newest.at < heartbeatMs) return;
    seq += 1;
    newest = { ...shot, seq, at: now(), changed: changed || moved, elements: (shot.elements ?? []).map((e, i) => ({ ...e, n: i + 1 })) };
    for (const waiter of waiters) waiter(newest);
  }

  return {
    tick,
    newest: () => newest,
    async start() {
      running = true;
      while (running) {
        try { await tick(); } catch {}
        await sleep(1000 / fps);
      }
    },
    stop() { running = false; },
    /** The first changed frame after `t`, or the newest one once `timeoutMs` passes. */
    waitChangeAfter(t, timeoutMs = 1500) {
      return new Promise((resolve) => {
        const waiter = (frame) => {
          if (frame.changed && frame.at > t) { waiters.delete(waiter); resolve(frame); }
        };
        waiters.add(waiter);
        sleep(timeoutMs).then(() => { if (waiters.delete(waiter)) resolve(newest); });
      });
    },
  };
}
