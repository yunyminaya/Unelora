import assert from "node:assert/strict";
import { test } from "node:test";
import { createFrameRing } from "./screen-pilot-frames.mjs";

function rig({ sleep = async () => {} } = {}) {
  let clock = 0;
  let pixels = 40;
  let window = { pid: 1, window_id: 10, app: "Safari", title: "" };
  const ring = createFrameRing({
    capture: async () => ({ jpeg: Buffer.from([pixels]), width: 1280, height: 800, window, elements: [{ token: "a", label: "Abrir", role: "AXButton", frame: { x: 1, y: 2, w: 3, h: 4 } }, { token: "b", label: "Buscar", role: "AXTextField" }] }),
    toGrid: (shot) => new Uint8Array(256 * 160).fill(shot.jpeg[0]),
    now: () => clock,
    sleep,
  });
  return { ring, at: (ms) => { clock = ms; }, paint: (value) => { pixels = value; }, move: (next) => { window = next; } };
}

test("a still screen sends one frame per heartbeat, not four a second", async () => {
  const { ring, at } = rig();
  const seqs = new Set();
  for (let ms = 0; ms <= 2000; ms += 250) { at(ms); await ring.tick(); seqs.add(ring.newest().seq); }
  assert.equal(seqs.size, 2);
});

test("a change makes a new frame at once", async () => {
  const { ring, at, paint } = rig();
  await ring.tick();
  at(250); paint(200); await ring.tick();
  assert.equal(ring.newest().seq, 2);
  assert.equal(ring.newest().at, 250);
});

test("waiting for a change gets the changed frame", async () => {
  const { ring, at, paint } = rig({ sleep: () => new Promise(() => {}) });
  await ring.tick();
  const waiting = ring.waitChangeAfter(0, 1500);
  at(250); paint(200); await ring.tick();
  assert.equal((await waiting).seq, 2);
});

test("with no change the wait ends with the newest frame", async () => {
  const { ring } = rig();
  await ring.tick();
  assert.equal((await ring.waitChangeAfter(0, 1500)).seq, 1);
});

test("another window in front is a new frame even with the same pixels", async () => {
  const { ring, at, move } = rig();
  await ring.tick();
  at(250); move({ pid: 2, window_id: 20, app: "Notas", title: "" }); await ring.tick();
  assert.equal(ring.newest().seq, 2);
  assert.equal(ring.newest().window.app, "Notas");
});

test("elements are numbered from 1 on every frame", async () => {
  const { ring } = rig();
  await ring.tick();
  assert.deepEqual(ring.newest().elements.map((e) => [e.n, e.token]), [[1, "a"], [2, "b"]]);
});
