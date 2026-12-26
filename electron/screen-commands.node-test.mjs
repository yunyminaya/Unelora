import assert from "node:assert/strict";
import { test } from "node:test";
import { openApps } from "./app-names.mjs";
import { installedApp, runQuickCommand, thisComputer, validQuickCommand } from "./quick-commands.mjs";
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

test("Windows programs go by the names people say, and Unelora never acts on itself there", async () => {
  const { calls, run } = desktop("Unelora.exe", "chrome.exe");
  assert.equal(await run({ kind: "scroll", direction: "down", pages: 2 }, "win32"), "Listo: bajé en Google Chrome.");
  await run({ kind: "shortcut", name: "reload" }, "win32");
  assert.deepEqual(calls.map(([tool, args]) => [tool, args.pid, args.amount ?? args.keys]), [["scroll", 101, 4], ["hotkey", 101, ["ctrl", "r"]]]);
  const open = openApps([{ app_name: "chrome.exe" }, { app_name: "WINWORD.EXE" }, { app_name: "raro.exe" }, { app_name: "Notas" }]);
  assert.deepEqual(["chrome", "Google Chrome", "word", "raro", "chrome.exe", "las notas", "edge"].map((said) => installedApp(said, open)?.id), ["chrome.exe", "chrome.exe", "WINWORD.EXE", "raro.exe", "chrome.exe", "Notas", undefined]);
});

test("the wheel turns over the window's largest part", async () => {
  const used = [];
  const screen = async (tool, args) => {
    if (tool === "list_windows") return { windows: [{ app_name: "notepad.exe", pid: 1, window_id: 2, z_index: 1 }] };
    if (tool === "get_window_state") return { elements: [{ element_token: "button", frame: { w: 20, h: 20 } }, { element_token: "page", frame: { w: 500, h: 400 } }, { element_token: "none" }] };
    used.push(args.element_token);
    return {};
  };
  await runQuickCommand({ ...es, kind: "scroll", direction: "up", pages: 1 }, signal, { ...thisComputer, platform: "win32" }, screen);
  assert.deepEqual(used, ["page"]);
});

test("browser keys are pressed only in a browser", async () => {
  const { calls, run } = desktop("Mail", "Safari");
  await assert.rejects(run({ kind: "shortcut", name: "reload" }), /Mail is in front, and it is not a browser/);
  await run({ kind: "shortcut", name: "next_tab" });
  assert.deepEqual(calls.map(([tool]) => tool), ["hotkey"]);
  assert.deepEqual(["Google Chrome Canary", "Firefox Developer Edition", "firefox", "Safariland", "Xcode"].map(isBrowser), [true, true, true, false, false]);
});

test("presses single keys, and each system's own combination", async () => {
  const { calls, run } = desktop("Notes");
  assert.equal(await run({ kind: "shortcut", name: "enter" }), "Listo: presioné Enter en Notes.");
  await run({ kind: "shortcut", name: "redo" }, "win32");
  await run({ kind: "shortcut", name: "redo" }, "linux");
  assert.deepEqual(calls.map(([tool, args]) => [tool, args.key ?? args.keys]), [["press_key", "return"], ["hotkey", ["ctrl", "y"]], ["hotkey", ["ctrl", "shift", "z"]]]);
});

test("clicks the one button the person named, and leaves the delicate ones to the AI", async () => {
  const frame = { x: 0, y: 0, w: 40, h: 20 };
  const button = (label, id, more = {}) => ({ label, element_token: `s00000001:${id}`, role: "AXButton", actions: ["AXPress"], frame, ...more });
  const elements = [button("Siguiente página", 1), button("Búsqueda", 2), button("Enviar", 3), button("Detalles", 4), button("Detalles", 5), button("Título", 6, { role: "AXStaticText", actions: [] }), button("Oculto", 7, { frame: { x: 0, y: 0, w: 0, h: 0 } }), button("Enviar a todos", 8)];
  const clicked = [];
  const screen = async (tool, args) => {
    assert.ok(lentScreenArguments(tool, args).arguments, `a lent screen takes ${tool} ${JSON.stringify(args)}`);
    if (tool === "list_windows") return { windows: [{ app_name: "Safari", pid: 1, window_id: 2, z_index: 1 }] };
    if (tool === "get_window_state") return { elements };
    clicked.push([tool, args.element_token]);
    return {};
  };
  const click = (name) => runQuickCommand({ ...es, kind: "click", name }, signal, { ...thisComputer, platform: "darwin" }, screen);
  assert.equal(await click("busqueda"), "Listo: hice clic en «Búsqueda» en Safari.");
  assert.equal(await click("Siguiente"), "Listo: hice clic en «Siguiente página» en Safari.");
  assert.deepEqual(clicked, [["click", "s00000001:2"], ["click", "s00000001:1"]]);
  await assert.rejects(click("enviar"), /may send, pay, delete/);
  await assert.rejects(click("Detalles"), /2 buttons named/);
  for (const name of ["Título", "Oculto", "Pagar"]) await assert.rejects(click(name), /no button named/);
  assert.equal(clicked.length, 2);
});

test("refuses anything outside the fixed list", () => {
  const valid = (command) => validQuickCommand({ ...es, ...command });
  assert.ok(valid({ kind: "scroll", direction: "up", pages: "little" }));
  for (const wrong of [
    { kind: "scroll", direction: "up", pages: 11 }, { kind: "scroll", direction: "left", pages: 1 }, { kind: "scroll", direction: "up", pages: 1, pid: 4 },
    { kind: "shortcut", name: "constructor" }, { kind: "shortcut", name: "quit" }, { kind: "shortcut", name: "find", keys: ["cmd", "q"] },
    { kind: "click", name: "  " }, { kind: "click", name: "a".repeat(81) }, { kind: "click", name: "OK", element_token: "s1:2" },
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

test("Enter is not pressed blindly where it sends a message or runs a command", async () => {
  for (const app of ["Messages", "WhatsApp", "Mail", "iTerm2", "WindowsTerminal.exe", "cmd.exe"]) {
    const { calls, run } = desktop(app);
    await assert.rejects(run({ kind: "shortcut", name: "enter" }, app.endsWith(".exe") ? "win32" : "darwin"), /was not pressed/, app);
    assert.deepEqual(calls, []);
  }
  const pressed = [];
  const page = (title) => async (tool, args) => (tool === "list_windows" ? { windows: [{ app_name: "Safari", title, pid: 1, window_id: 2, z_index: 1 }] } : void pressed.push(args.key));
  const enter = (title) => runQuickCommand({ ...es, kind: "shortcut", name: "enter" }, signal, { ...thisComputer, platform: "darwin" }, page(title));
  await assert.rejects(enter("(3) WhatsApp"), /was not pressed/);
  await enter("Zapatos - Google Search");
  assert.deepEqual(pressed, ["return"]);
});

test("clicks what is under the pointer, unless it may send, pay or delete or has no name", async () => {
  const at = (x, w, label, id) => ({ label, element_token: `s00000001:${id}`, role: "AXButton", actions: ["AXPress"], frame: { x, y: 0, w, h: 20 } });
  const elements = [{ label: "Página", element_token: "s00000001:0", role: "AXGroup", frame: { x: 0, y: 0, w: 500, h: 500 } }, at(0, 40, "Siguiente", 1), at(50, 40, "Pagar", 2), at(100, 40, "", 3)];
  const acted = [];
  let x = 10;
  const screen = async (tool, args) => {
    assert.ok(lentScreenArguments(tool, args).arguments, `a lent screen takes ${tool} ${JSON.stringify(args)}`);
    if (tool === "list_windows") return { windows: [{ app_name: "Safari", pid: 1, window_id: 2, z_index: 1 }] };
    if (tool === "get_window_state") return { elements };
    if (tool === "get_cursor_position") return { x, y: 10 };
    acted.push([tool, args.element_token]);
    return {};
  };
  const point = (button) => runQuickCommand({ ...es, kind: "pointer", button }, signal, { ...thisComputer, platform: "darwin" }, screen);
  assert.equal(await point("left"), "Listo: hice clic en «Siguiente» en Safari.");
  assert.equal(await point("double"), "Listo: hice doble clic en «Siguiente» en Safari.");
  for (x of [60, 110]) await assert.rejects(point("left"), /was not pressed/);
  x = 60;
  assert.equal(await point("right"), "Listo: hice clic derecho en «Pagar» en Safari.");
  x = 300;
  await assert.rejects(point("left"), /nothing to click/);
  assert.deepEqual(acted, [["click", "s00000001:1"], ["double_click", "s00000001:1"], ["right_click", "s00000001:2"]]);
});

test("presses a spoken combination with each system's keys, never one that quits, signs out or sends", async () => {
  const { calls, run } = desktop("Notes");
  assert.equal(await run({ kind: "keys", modifiers: ["shift", "cmd"], key: "n" }), "Listo: presioné cmd+shift+n en Notes.");
  await run({ kind: "keys", modifiers: ["cmd"], key: "t" }, "win32");
  await run({ kind: "shortcut", name: "full_screen" }, "linux");
  await run({ kind: "shortcut", name: "full_screen" });
  await run({ kind: "scroll", direction: "down", pages: "half" });
  assert.deepEqual(calls.map(([, args]) => args.keys ?? args.key ?? args.amount), [["cmd", "shift", "n"], ["ctrl", "t"], "f11", ["ctrl", "cmd", "f"], 15]);
  await assert.rejects(run({ kind: "shortcut", name: "minimize" }, "win32"), /no key for that/);
  await assert.rejects(desktop("Mail").run({ kind: "keys", modifiers: ["cmd"], key: "n" }), /were not pressed/);
  for (const [modifiers, key] of [[["cmd"], "q"], [["cmd", "shift"], "d"], [["shift"], "t"], [[], "t"], [["cmd"], "return"], [["win"], "l"], [["cmd", "cmd"], "t"]]) {
    assert.equal(validQuickCommand({ ...es, kind: "keys", modifiers, key }), false, `${modifiers}+${key}`);
  }
});

test("starts an email to one plain address, with nothing else in it", async () => {
  const ran = [];
  const host = { ...thisComputer, platform: "darwin", apps: () => [], run: async (...call) => { ran.push(call.slice(0, 2)); return ""; } };
  assert.equal(await runQuickCommand({ ...es, kind: "draft", to: "ana@example.com" }, signal, host), "Listo: abrí un correo nuevo para ana@example.com. No lo envié.");
  await runQuickCommand({ ...es, kind: "open", app: "github.com/trending" }, signal, host);
  assert.deepEqual(ran, [["/usr/bin/open", ["mailto:ana@example.com"]], ["/usr/bin/open", ["https://github.com/trending"]]]);
  for (const to of ["ana@example.com?bcc=b@example.com", "ana", "a@b", "ana@example.com,b@example.com", "'; rm@example.com"]) assert.equal(validQuickCommand({ ...es, kind: "draft", to }), false, to);
  for (const app of ["github.com/../etc", "github.com/a?b=c", "github.com//evil", "file:///etc"]) await assert.rejects(runQuickCommand({ ...es, kind: "open", app }, signal, host), /no installed app/, app);
});
