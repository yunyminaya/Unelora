import assert from "node:assert/strict";
import { test } from "node:test";
import { guideLayout } from "./guide-overlay.mjs";
import { takesForeground } from "./lent-screen-presence.mjs";
import { guideRefusal, showOnScreen } from "./screen-guide.mjs";

const at = { pid: 7, window_id: 70 };
const button = (label, x, y, extra = {}) => ({ label, role: "AXButton", actions: ["AXPress"], frame: { x, y, w: 120, h: 40 }, ...extra });

function desktop({ elements = [], windows = [], window = {} } = {}) {
  const calls = [], drawn = [];
  const mine = { app_name: "Safari", ...at, z_index: 3, bounds: { x: 300, y: 200, width: 500, height: 300 }, ...window };
  const call = async (tool, args) => {
    calls.push(tool);
    if (tool === "list_windows") return { structuredContent: { windows: [mine, ...windows] } };
    assert.equal(tool, "get_window_state");
    return { structuredContent: { elements: elements.filter((one) => !args.query || one.label?.toLowerCase().includes(args.query.toLowerCase())) } };
  };
  const overlay = { show: async (mark) => void drawn.push(mark), clear: () => drawn.push("clear") };
  return { calls, drawn, show: (args) => showOnScreen({ ...at, text: "Toca aquí", ...args }, call, overlay) };
}

test("rings the named control and only ever reads the screen", async () => {
  const d = desktop({ elements: [{ label: "Guardar los cambios", frame: { x: 310, y: 210, w: 400, h: 200 } }, button("Guardar", 400, 312), button("Guardar como", 560, 312)] });
  const { content } = await d.show({ name: "guardar" });
  assert.deepEqual(d.drawn, [{ box: { x: 400, y: 312, width: 120, height: 40 }, text: "Toca aquí", app: "Safari" }]);
  assert.deepEqual([...new Set(d.calls)], ["list_windows", "get_window_state"]);
  assert.match(content[0].text, /You clicked nothing/);
});

test("finds a name said without its accent", async () => {
  const d = desktop({ elements: [button("Configuración", 400, 312)] });
  await d.show({ name: "configuracion" });
  assert.equal(d.drawn.length, 1);
});

test("rings part of the window when the control has no name", async () => {
  const d = desktop();
  await d.show({ area: { x: 0.5, y: 0.5, width: 0.2, height: 0.1 } });
  assert.deepEqual(d.drawn[0].box, { x: 550, y: 350, width: 100, height: 30 });
});

test("never rings what the person could not see, and says what to do", async () => {
  const save = button("Guardar", 400, 312);
  await assert.rejects(desktop({ elements: [button("Enviar", 400, 312)] }).show({ name: "Guardar" }), /It has: Enviar/);
  await assert.rejects(desktop({ elements: [button("Guardar", 400, 900)] }).show({ name: "Guardar" }), /scroll to it/);
  const over = { app_name: "Notas", pid: 8, window_id: 80, z_index: 9, bounds: { x: 350, y: 250, width: 300, height: 300 } };
  await assert.rejects(desktop({ elements: [save], windows: [over] }).show({ name: "Guardar" }), /Notas covers that spot/);
  await desktop({ elements: [save], windows: [{ ...over, z_index: 1 }] }).show({ name: "Guardar" });
  await assert.rejects(desktop({ elements: [save] }).show({ name: "Guardar", window_id: 71 }), /not on the screen/);
});

test("takes only its own arguments", async () => {
  const good = { ...at, name: "Save", text: "Click" };
  assert.equal(guideRefusal(good), null);
  assert.equal(guideRefusal({ clear: true }), null);
  for (const wrong of [null, [], {}, { ...good, script: "x" }, { ...good, text: "a\nb" }, { ...good, text: "a".repeat(161) }, { ...good, area: { x: 0, y: 0, width: 1, height: 1 } },
    { ...good, name: undefined }, { ...good, name: undefined, area: { x: 0.9, y: 0, width: 0.5, height: 1 } }, { ...good, pid: "7" }]) assert.ok(guideRefusal(wrong), JSON.stringify(wrong));
  const d = desktop();
  await d.show({ clear: true });
  assert.deepEqual([d.drawn, d.calls], [["clear"], []]);
});

test("showing never waits for the person to step away", () => {
  assert.equal(takesForeground("show_on_screen", { clear: true }), false);
  assert.equal(takesForeground("show_on_screen", at), false);
});

test("the words stay on the display, below the ring or above it near the bottom", () => {
  const display = { x: 1440, y: 0, width: 1000, height: 800 };
  assert.deepEqual(guideLayout({ x: 1440, y: 10, width: 40, height: 20 }, display), { ring: { left: 0, top: 4, width: 46, height: 32 }, card: { left: 12, top: 48 } });
  const low = guideLayout({ x: 2380, y: 760, width: 60, height: 30 }, display);
  assert.deepEqual([low.card.left, low.card.top, low.card.bottom], [708, undefined, 58]);
});
