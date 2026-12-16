import assert from "node:assert/strict";
import { test } from "node:test";
import { runQuickCommand, thisComputer, validQuickCommand } from "./quick-commands.mjs";
import { isBrowser, screenAnswer } from "./screen-commands.mjs";
import { lentScreenArguments } from "./lent-screen-tools.mjs";

const signal = new AbortController().signal;
const es = { language: "es" };

function desktop(...apps) {
  const calls = [];
  const windows = apps.map((app_name, index) => ({ app_name, pid: 100 + index, window_id: 900 + index, z_index: 50 - index }));
  const screen = async (tool, args) => {
    assert.ok(lentScreenArguments(tool, args).arguments, `a lent screen takes ${tool} ${JSON.stringify(args)}`);
    if (tool === "list_windows") return { windows: [...windows].reverse() };
    if (tool === "get_window_state") return { elements: [{ element_token: `s0000000${args.window_id - 899}:0` }] };
    calls.push([tool, args]);
    return {};
  };
  const run = (command, platform = "darwin") => runQuickCommand({ ...es, ...command }, signal, { ...thisComputer, platform }, screen);
  return { calls, run };
}

test("acts on the window in front, never on Unelora itself", async () => {
  const { calls, run } = desktop("Unelora", "Safari", "Notes");
  assert.equal(await run({ kind: "scroll", direction: "down", pages: 2 }), "Listo: bajé en Safari.");
  assert.equal(await run({ kind: "type", text: "¡Hola, Añá!" }), "Listo: escribí «¡Hola, Añá!» en Safari. No lo envié.");
  assert.deepEqual(calls, [
    ["scroll", { pid: 101, window_id: 901, delivery_mode: "foreground", element_token: "s00000002:0", direction: "down", by: "page", amount: 2 }],
    ["type_text", { pid: 101, window_id: 901, delivery_mode: "foreground", text: "¡Hola, Añá!" }],
  ]);
  await assert.rejects(desktop("Unelora").run({ kind: "scroll", direction: "up", pages: 1 }), /no app window/);
});

test("uses each system's own keys", async () => {
  for (const [platform, keys] of [["darwin", ["cmd", "r"]], ["linux", ["ctrl", "r"]]]) {
    const { calls, run } = desktop("google-chrome");
    await run({ kind: "shortcut", name: "reload" }, platform);
    assert.deepEqual(calls[0][1].keys, keys);
  }
});

test("browser keys are pressed only in a browser", async () => {
  const { calls, run } = desktop("Mail", "Safari");
  await assert.rejects(run({ kind: "shortcut", name: "reload" }), /Mail is in front, and it is not a browser/);
  await run({ kind: "shortcut", name: "next_tab" });
  assert.deepEqual(calls.map(([tool]) => tool), ["hotkey"]);
  assert.deepEqual(["Google Chrome Canary", "Firefox Developer Edition", "firefox", "Safariland", "Xcode"].map(isBrowser), [true, true, true, false, false]);
});

test("refuses anything outside the fixed list", () => {
  const valid = (command) => validQuickCommand({ ...es, ...command });
  assert.ok(valid({ kind: "scroll", direction: "up", pages: "little" }));
  for (const wrong of [
    { kind: "scroll", direction: "up", pages: 11 }, { kind: "scroll", direction: "left", pages: 1 }, { kind: "scroll", direction: "up", pages: 1, pid: 4 },
    { kind: "shortcut", name: "constructor" }, { kind: "shortcut", name: "quit" }, { kind: "shortcut", name: "find", keys: ["cmd", "q"] },
    { kind: "type", text: "rm -rf\n" }, { kind: "type", text: "a\tb" }, { kind: "type", text: " " }, { kind: "type", text: "a".repeat(201) },
  ]) assert.equal(valid(wrong), false, JSON.stringify(wrong));
});

test("a call that did not act is an error, so the AI takes over", async () => {
  assert.deepEqual(screenAnswer({ content: [], structuredContent: { effect: "unverifiable" } }), { effect: "unverifiable" });
  for (const result of [{ isError: true, content: [{ type: "text", text: "no" }] }, { content: [], structuredContent: { effect: "refused" } }, { content: [], structuredContent: { refusal: { code: "x" } } }]) {
    assert.throws(() => screenAnswer(result));
  }
  await assert.rejects(runQuickCommand({ ...es, kind: "scroll", direction: "up", pages: 1 }, signal, { ...thisComputer, platform: "darwin" }), /cannot be controlled/);
});
