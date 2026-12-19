import assert from "node:assert/strict";
import { test } from "node:test";
import { MUTATING, createLineSplitter, parseLine } from "./screen-pilot-commands.mjs";

test("reads each order the model writes", () => {
  assert.deepEqual(parseLine("click 412 300"), { verb: "click", raw: "click 412 300", x: 412, y: 300 });
  assert.deepEqual(parseLine("click #7"), { verb: "click", raw: "click #7", element: 7 });
  assert.equal(parseLine('type "hola mundo"').text, "hola mundo");
  assert.deepEqual(parseLine("press cmd+s").keys, ["cmd", "s"]);
  assert.deepEqual(parseLine("scroll down 3"), { verb: "scroll", raw: "scroll down 3", direction: "down", amount: 3 });
  assert.deepEqual(parseLine("drag 10 20 300 400"), { verb: "drag", raw: "drag 10 20 300 400", x: 10, y: 20, to: { x: 300, y: 400 } });
  assert.equal(parseLine("wait 1.5").seconds, 1.5);
  assert.equal(parseLine('say "listo"').text, "listo");
  assert.equal(parseLine("done").verb, "done");
  assert.equal(parseLine("finish").verb, "done");
  assert.equal(parseLine("double #2").verb, "double");
  assert.equal(parseLine("right_click 5 6").verb, "right");
});

test("a misspelt or half order is rejected with its reason", () => {
  const rejected = parseLine("clik 1 2");
  assert.equal(rejected.rejected, true);
  assert.match(rejected.reason, /clik/);
  assert.equal(parseLine("click 12").rejected, true);
  assert.equal(parseLine('type "sin cerrar').rejected, true);
});

test("lines come out only once they are complete", () => {
  const split = createLineSplitter();
  assert.deepEqual(split.push("click 1"), []);
  assert.deepEqual(split.push(' 2\ntype "a'), ["click 1 2"]);
  assert.deepEqual(split.push('"\n'), ['type "a"']);
  assert.deepEqual(split.push("done"), []);
  assert.deepEqual(split.end(), ["done"]);
});

test("blank lines and markdown fences are skipped", () => {
  const split = createLineSplitter();
  assert.deepEqual(split.push("```\n\nclick 3 4\n```\n"), ["click 3 4"]);
});

test("orders that change something are known", () => {
  for (const verb of ["click", "double", "right", "drag", "scroll", "type", "press"]) assert.ok(MUTATING.has(verb), verb);
  for (const verb of ["wait", "say", "done"]) assert.ok(!MUTATING.has(verb), verb);
});
