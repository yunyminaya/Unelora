import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createPrivateScreen } from "./private-screen.mjs";
import { validQuickCommand } from "./quick-commands.mjs";
import { createSharedCua, executeSharedOperation } from "./shared-computer-access.mjs";

const OPEN = [{ app_name: "Safari", pid: 1, window_id: 10 }, { app_name: "Mail", pid: 2, window_id: 20 }, { app_name: "Notas", pid: 3, window_id: 30 }];
const windows = async () => OPEN;
const ES = { language: "es" };
const signal = new AbortController().signal;

async function place(t) {
  const dir = await mkdtemp(path.join(tmpdir(), "private-screen-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return path.join(dir, "private-screen.json");
}

test("the person's words keep agents to one open app, across restarts, until they end it", async (t) => {
  const file = await place(t);
  const screen = createPrivateScreen({ file });
  await screen.admit("get_desktop_state", {}, windows);
  assert.match(await screen.obey({ kind: "only_app", app: "safari", ...ES }, windows), /solo pueden ver y usar Safari/);
  if (process.platform !== "win32") assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.equal(createPrivateScreen({ file }).app(), "Safari");
  await assert.rejects(screen.admit("get_desktop_state", {}, windows), /Private mode is on/);
  assert.match(await screen.obey({ kind: "only_app", app: "las notas", ...ES }, windows), /usar Notas/);
  assert.match(await screen.obey({ kind: "all_apps", ...ES }, windows), /quité el modo privado/);
  await screen.admit("get_desktop_state", {}, windows);
  assert.equal(createPrivateScreen({ file }).app(), null);
});

test("an app that is not open changes nothing and says so", async (t) => {
  const file = await place(t);
  const screen = createPrivateScreen({ file });
  await assert.rejects(screen.obey({ kind: "only_app", app: "el precio", ...ES }, windows), /NOT changed/);
  assert.equal(screen.app(), null);
  await screen.obey({ kind: "only_app", app: "safari", ...ES }, windows);
  await assert.rejects(screen.obey({ kind: "only_app", app: "chrome", ...ES }, windows), /NOT changed/);
  assert.equal(screen.app(), "Safari");
});

test("a record that cannot be read lets agents see no app", async (t) => {
  const file = await place(t);
  for (const broken of ["{", "{}", "null"]) {
    await writeFile(file, broken);
    const screen = createPrivateScreen({ file });
    await assert.rejects(screen.admit("get_window_state", { pid: 1, window_id: 10 }, windows), /only no app/, broken);
  }
});

test("only calls about the app's own windows pass", async (t) => {
  const screen = createPrivateScreen({ file: await place(t) });
  await screen.obey({ kind: "only_app", app: "safari", ...ES }, windows);
  const mine = { pid: 1, window_id: 10 };
  for (const [tool, args] of [["get_window_state", mine], ["click", { ...mine, x: 1, y: 2 }], ["hotkey", { ...mine, keys: ["cmd", "t"] }], ["hotkey", { ...mine, keys: ["cmd", "left"] }],
    ["press_key", { ...mine, key: "tab" }], ["press_key", { ...mine, key: "space" }], ["type_text", { ...mine, text: "hola" }], ["launch_app", { name: "Safari" }], ["list_windows", {}],
    ["get_screen_size", {}], ["show_on_screen", { clear: true }], ["show_on_screen", { ...mine, name: "Guardar", text: "Aquí" }]]) await screen.admit(tool, args, windows);
  for (const [tool, args] of [["get_window_state", { pid: 2, window_id: 20 }], ["get_window_state", { pid: 1, window_id: 20 }], ["get_window_state", { pid: 1 }], ["click", { element_token: "s1:0" }],
    ["click", { ...mine, scope: "desktop" }], ["get_desktop_state", {}], ["get_accessibility_tree", {}], ["list_apps", {}], ["launch_app", { name: "Mail" }], ["launch_app", { name: "Safari", urls: ["https://a.test"] }],
    ["launch_app", { name: "Safari", bundle_id: "com.apple.mail" }], ["browser_click", { tab_id: "1" }], ["get_browser_state", mine], ["move_cursor", { x: 1, y: 1 }], ["a_newer_tool", mine],
    ["hotkey", { ...mine, keys: ["cmd", "tab"] }], ["hotkey", { ...mine, keys: ["Command", "Space"] }], ["hotkey", { ...mine, keys: ["cmd", "shift", "4"] }], ["hotkey", { ...mine, keys: ["ctrl", "left"] }],
    ["press_key", { ...mine, key: "tab", modifiers: ["cmd"] }], ["show_on_screen", { pid: 2, window_id: 20, name: "Enviar", text: "Aquí" }]]) {
    await assert.rejects(screen.admit(tool, args, windows), /Private mode is on/, `${tool} ${JSON.stringify(args)}`);
  }
});

test("on a lent computer the rule holds for every way to the screen", async (t) => {
  const file = await place(t);
  const script = path.join(path.dirname(file), "driver.mjs");
  await writeFile(script, `import readline from 'node:readline';
readline.createInterface({input:process.stdin}).on('line', line => { const m=JSON.parse(line); if(!m.id)return;
const list={windows:${JSON.stringify(OPEN)}};
const result=m.method==='initialize'?{protocolVersion:'2024-11-05',capabilities:{}}:m.params.name==='list_windows'?{content:[{type:'text',text:JSON.stringify(list)}],structuredContent:list}:{content:[{type:'text',text:'saw '+m.params.name}]};
process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result})+'\\n'); });`);
  const privacy = createPrivateScreen({ file });
  const cua = createSharedCua({ mcpCommand: process.execPath, mcpArgs: [script] }, { privacy });
  t.after(() => cua.close());
  const grant = { enabled: true, computer: true, terminal: true, folders: [] };
  const ask = (operation) => executeSharedOperation(grant, operation, signal, async () => cua, async () => ({ call: async () => "mcp" }), privacy);
  const call = (tool_name, args = {}) => ask({ action: "computer_call", tool_name, arguments: args });
  assert.equal((await call("get_desktop_state")).content[0].text, "saw get_desktop_state");
  let ended = 0;
  privacy.onLimited(() => { ended += 1; });
  assert.match((await ask({ action: "quick_command", arguments: { kind: "only_app", app: "safari", ...ES } })).content[0].text, /Safari/);
  assert.equal(ended, 1);
  const listed = await call("list_windows");
  assert.doesNotMatch(JSON.stringify(listed), /Mail|Notas/);
  assert.deepEqual(listed.structuredContent.windows, [OPEN[0]]);
  assert.equal((await call("get_window_state", { pid: 1, window_id: 10 })).content[0].text, "saw get_window_state");
  await assert.rejects(call("get_window_state", { pid: 2, window_id: 20 }), /Private mode is on/);
  await assert.rejects(call("get_desktop_state"), /Private mode is on/);
  await assert.rejects(ask({ action: "run_command", command: "echo hi" }), /terminal is off/);
  assert.match((await ask({ action: "quick_command", arguments: { kind: "only_app", app: "mail", ...ES } })).content[0].text, /Mail/);
  await assert.rejects(call("get_window_state", { pid: 1, window_id: 10 }), /only Mail/);
  await ask({ action: "quick_command", arguments: { kind: "all_apps", language: "en" } });
  assert.equal((await call("get_desktop_state")).content[0].text, "saw get_desktop_state");
});

test("the order names an app or nothing else", () => {
  assert.equal(validQuickCommand({ kind: "only_app", app: "safari", ...ES }), true);
  assert.equal(validQuickCommand({ kind: "all_apps", ...ES }), true);
  for (const bad of [{ kind: "only_app", ...ES }, { kind: "only_app", app: "", ...ES }, { kind: "all_apps", app: "x", ...ES }, { kind: "only_app", app: "safari", pid: 1, ...ES }]) assert.equal(validQuickCommand(bad), false);
});

test("the lent Chrome is shut while private mode is on", async () => {
  const source = await readFile(new URL("./computer-sharing.mjs", import.meta.url), "utf8");
  assert.match(source, /chrome: grant\.chrome === true && supportsChrome\.has\(env\.id\) && \(privacy\?\.app\(\) \?\? null\) === null/);
});
