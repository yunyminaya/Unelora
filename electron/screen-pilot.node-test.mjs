import assert from "node:assert/strict";
import { test } from "node:test";
import { runScreenPilot } from "./screen-pilot.mjs";

const frame = (seq = 1) => ({ seq, at: seq, window: { pid: 1, window_id: 1, app: "Safari", title: "" }, elements: [{ n: 1, token: "t1", label: "Abrir", role: "AXButton" }, { n: 2, token: "t2", label: "Enviar", role: "AXButton" }] });

function rig({ turns, stopAfter = Infinity, moveAfter = Infinity }) {
  const log = [];
  let calls = 0;
  let current = frame(1);
  const frames = { newest: () => current, waitChangeAfter: async () => (current = frame(current.seq + 1)) };
  const histories = [];
  let turn = 0;
  const plan = async function* ({ history, frame: seen }) {
    histories.push([...history]);
    log.push(`turn ${seen.seq}`);
    const lines = turns[Math.min(turn++, turns.length - 1)];
    for (const line of lines) { log.push(`wrote ${line}`); yield `${line}\n`; await new Promise((r) => setImmediate(r)); }
    log.push("stream end");
  };
  const screen = async (tool) => { calls += 1; log.push(`did ${tool}`); return {}; };
  return { log, histories, plan, frames, screen, calls: () => calls, stopped: () => calls >= stopAfter, cursorMoved: async () => calls >= moveAfter };
}

test("the first order runs before the model has finished writing", async () => {
  const r = rig({ turns: [["click #1", 'type "hola"', "done"]] });
  const out = await runScreenPilot({ task: "x", ...r, sleep: async () => {} });
  assert.equal(out.status, "done");
  assert.ok(r.log.indexOf("did click") < r.log.indexOf("wrote done"));
});

test("a rejected line drops the rest of its turn and the next turn hears why", async () => {
  const r = rig({ turns: [["clik #1", "click #1"], ["done"]] });
  const out = await runScreenPilot({ task: "x", ...r, sleep: async () => {} });
  assert.equal(out.status, "done");
  assert.equal(r.calls(), 0);
  assert.match(r.histories[1].join(" "), /clik/);
});

test("nothing written after done runs", async () => {
  const r = rig({ turns: [["done", "click #1"]] });
  await runScreenPilot({ task: "x", ...r, sleep: async () => {} });
  assert.equal(r.calls(), 0);
});

test("a risky order stops and asks, and runs once confirmed", async () => {
  const r = rig({ turns: [["click #2", "done"]] });
  const asked = await runScreenPilot({ task: "x", ...r, sleep: async () => {} });
  assert.equal(asked.status, "ask");
  assert.equal(asked.ask, "click #2");
  assert.equal(r.calls(), 0);
  const again = rig({ turns: [["click #2", "done"]] });
  const out = await runScreenPilot({ task: "x", confirmed: "click #2", ...again, sleep: async () => {} });
  assert.equal(out.status, "done");
  assert.equal(again.calls(), 1);
});

test("Esc twice or the person's own mouse stops the next line", async () => {
  const stop = rig({ turns: [["click #1", "click #1", "done"]], stopAfter: 1 });
  assert.equal((await runScreenPilot({ task: "x", ...stop, sleep: async () => {} })).status, "stopped");
  assert.equal(stop.calls(), 1);
  const mouse = rig({ turns: [["click #1", "click #1", "done"]], moveAfter: 1 });
  assert.equal((await runScreenPilot({ task: "x", ...mouse, sleep: async () => {} })).status, "paused");
  assert.equal(mouse.calls(), 1);
});

test("it stops at 200 actions", async () => {
  const r = rig({ turns: [Array.from({ length: 201 }, () => "click #1")] });
  const out = await runScreenPilot({ task: "x", ...r, sleep: async () => {} });
  assert.equal(out.status, "limit");
  assert.equal(r.calls(), 200);
});

test("after an action the next turn looks at the frame that came after it", async () => {
  const r = rig({ turns: [["click #1"], ["done"]] });
  await runScreenPilot({ task: "x", ...r, sleep: async () => {} });
  assert.deepEqual(r.log.filter((l) => l.startsWith("turn")), ["turn 1", "turn 2"]);
});

test("what it says goes out as it says it", async () => {
  const said = [];
  const r = rig({ turns: [['say "voy"', "done"]] });
  const out = await runScreenPilot({ task: "x", ...r, onSay: (text) => said.push(text), sleep: async () => {} });
  assert.deepEqual(said, ["voy"]);
  assert.deepEqual(out.said, ["voy"]);
});
