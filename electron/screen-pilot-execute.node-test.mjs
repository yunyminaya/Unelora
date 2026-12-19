import assert from "node:assert/strict";
import { test } from "node:test";
import { parseLine } from "./screen-pilot-commands.mjs";
import { executeCommand } from "./screen-pilot-execute.mjs";

const frame = { window: { pid: 7, window_id: 70, app: "Safari", title: "" }, elements: [{ n: 3, token: "tok3", label: "Buscar" }] };
const win = { pid: 7, window_id: 70, delivery_mode: "foreground" };

async function run(line) {
  const calls = [];
  const said = await executeCommand(parseLine(line), frame, async (tool, args) => { calls.push([tool, args]); return {}; }, { sleep: async () => {} });
  return { calls, said };
}

test("each order becomes its computer call on the window of the frame", async () => {
  assert.deepEqual((await run("click #3")).calls, [["click", { ...win, element_token: "tok3" }]]);
  assert.deepEqual((await run("click 412 300")).calls, [["click", { ...win, x: 412, y: 300 }]]);
  assert.deepEqual((await run("double #3")).calls, [["double_click", { ...win, element_token: "tok3" }]]);
  assert.deepEqual((await run("right 5 6")).calls, [["right_click", { ...win, x: 5, y: 6 }]]);
  assert.deepEqual((await run('type "hola"')).calls, [["type_text", { ...win, text: "hola" }]]);
  assert.deepEqual((await run("press cmd+s")).calls, [["hotkey", { ...win, keys: ["cmd", "s"] }]]);
  assert.deepEqual((await run("press return")).calls, [["press_key", { ...win, key: "return" }]]);
  assert.deepEqual((await run("scroll down 3")).calls, [["scroll", { ...win, direction: "down", amount: 3, by: "line" }]]);
  assert.deepEqual((await run("drag 1 2 3 4")).calls, [["drag", { ...win, from_x: 1, from_y: 2, to_x: 3, to_y: 4 }]]);
});

test("orders that touch nothing make no call", async () => {
  for (const line of ["wait 0.1", 'say "voy"', "done"]) assert.deepEqual((await run(line)).calls, [], line);
});

test("an element that is not on this frame is refused", async () => {
  await assert.rejects(run("click #99"), /99/);
});

test("it says what it did", async () => {
  assert.match((await run("click #3")).said, /Buscar/);
});
