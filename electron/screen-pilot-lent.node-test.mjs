import assert from "node:assert/strict";
import { test } from "node:test";
import { pilotOnScreen } from "./screen-pilot-lent.mjs";

function mac({ turns = [["click #1", "done"]], label = "Nueva nota", personMoves = false } = {}) {
  const calls = [];
  const asked = [];
  let pointer = { x: 10, y: 10 };
  let clicked = false;
  let shade = 0;
  const call = async (tool, args) => {
    calls.push([tool, args]);
    if (tool === "list_windows") return { structuredContent: { windows: [{ pid: 4, window_id: 40, z_index: 1, app_name: "Notes", title: "Nota" }] } };
    if (tool === "get_window_state" && args.include_accessibility_tree === false) {
      if (clicked && personMoves) pointer = { x: 500, y: 500 };
      return { structuredContent: {}, content: [{ type: "image", data: Buffer.from("png").toString("base64"), mimeType: "image/png" }] };
    }
    if (tool === "get_window_state") return { structuredContent: { elements: [{ element_token: "tok-a", label, role: "AXButton", frame: { x: 1, y: 1, w: 9, h: 9 } }] } };
    if (tool === "click") clicked = true;
    return { structuredContent: {} };
  };
  const plan = async function* (body) { const lines = turns[Math.min(asked.length, turns.length - 1)]; asked.push(body); for (const line of lines) yield `${line}\n`; };
  const image = { read: () => ({ jpeg: Buffer.from([0xff, 0xd8, 0xff]), width: 800, height: 600, grid: new Uint8Array(256 * 160).fill((shade += 40) % 256) }) };
  const run = (task = "nueva nota", confirmed, say) => pilotOnScreen({ task, confirmed }, { call, plan, image, say, cursor: () => pointer, signal: new AbortController().signal, sleep: async () => {} });
  return { calls, asked, run, clicks: () => calls.filter(([tool]) => tool === "click").length };
}

test("it works on the window in front with the orders the bot sends and says what it did", async () => {
  const m = mac();
  const said = await m.run();
  assert.deepEqual(m.calls.find(([tool]) => tool === "click"), ["click", { pid: 4, window_id: 40, delivery_mode: "foreground", element_token: "tok-a" }]);
  assert.match(said, /Nueva nota/);
  assert.equal(m.asked[0].task, "nueva nota");
  assert.equal(m.asked[0].image, Buffer.from([0xff, 0xd8, 0xff]).toString("base64"));
  assert.deepEqual(m.asked[0].elements, [{ n: 1, role: "AXButton", label: "Nueva nota" }]);
  assert.equal(m.asked[0].platform, process.platform);
});

test("the live view asks for the picture alone; the elements once per turn", async () => {
  const m = mac({ turns: [["click #1"], ["done"]] });
  await m.run();
  const looks = m.calls.filter(([tool]) => tool === "get_window_state");
  assert.ok(looks.some(([, args]) => args.include_accessibility_tree === false && args.max_dimension === 1280));
  assert.equal(looks.filter(([, args]) => args.include_accessibility_tree !== false).length, 2);
});

test("a risky order comes back as a question with the exact line, and runs once confirmed", async () => {
  const m = mac({ label: "Enviar" });
  const question = await m.run();
  assert.match(question, /click #1/);
  assert.equal(m.clicks(), 0);
  const again = mac({ label: "Enviar" });
  await again.run("nueva nota", "click #1");
  assert.equal(again.clicks(), 1);
});

test("when the person moves the mouse the pilot pauses and says so", async () => {
  const m = mac({ turns: [["click #1"], ["click #1", "done"]], personMoves: true });
  assert.match(await m.run(), /mouse/i);
  assert.equal(m.clicks(), 1);
});

test("each thing the bot says goes out the moment it says it", async () => {
  const heard = [];
  const m = mac({ turns: [['say "voy"', "click #1", 'say "listo"', "done"]] });
  const said = await m.run("nueva nota", undefined, (text) => heard.push(text));
  assert.deepEqual(heard, ["voy", "listo"]);
  assert.match(said, /voy/);
});
