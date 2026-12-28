import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createAgentRules } from "./agent-rules.mjs";
import { validQuickCommand } from "./quick-commands.mjs";
import { createSharedCua, executeSharedOperation } from "./shared-computer-access.mjs";

const OPEN = [{ app_name: "Safari", pid: 1, window_id: 10 }, { app_name: "Mail", pid: 2, window_id: 20 }, { app_name: "Mailspring", pid: 3, window_id: 30 }];
const windows = async () => OPEN;
const ES = { language: "es" };
const signal = new AbortController().signal;

async function place(t) {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), "agent-rules-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return path.join(dir, "agent-rules.json");
}

async function lentComputer(t, file) {
  const script = path.join(path.dirname(file), "driver.mjs");
  await writeFile(script, `import readline from 'node:readline';
readline.createInterface({input:process.stdin}).on('line', line => { const m=JSON.parse(line); if(!m.id)return;
const list={windows:${JSON.stringify(OPEN)}};
const result=m.method==='initialize'?{protocolVersion:'2024-11-05',capabilities:{}}:m.params.name==='list_windows'?{content:[{type:'text',text:JSON.stringify(list)}],structuredContent:list}:{content:[{type:'text',text:'did '+m.params.name}]};
process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result})+'\\n'); });`);
  const rules = createAgentRules({ file });
  const cua = createSharedCua({ mcpCommand: process.execPath, mcpArgs: [script] }, { rules });
  t.after(() => cua.close());
  const folder = { id: "f", path: path.dirname(file), write: true };
  const grant = { enabled: true, computer: true, terminal: true, folders: [folder], protectedPaths: [] };
  const ask = (operation) => executeSharedOperation(grant, operation, signal, async () => cua, async () => ({ call: async () => "mcp" }), undefined, rules);
  return { rules, ask, call: (tool_name, args = {}) => ask({ action: "computer_call", tool_name, arguments: args }), order: async (command) => (await ask({ action: "quick_command", arguments: { ...ES, ...command } })).content[0].text };
}

test("a note reaches agents with its own app's window and no other, across restarts", async (t) => {
  const file = await place(t);
  const { call, order } = await lentComputer(t, file);
  assert.match(await order({ kind: "note_add", app: "mail", text: "firma con Saludos, Yuny" }), /en Mail/);
  if (process.platform !== "win32") assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.match(JSON.stringify(await call("get_window_state", { pid: 2, window_id: 20 })), /firma con Saludos, Yuny/);
  for (const other of [{ pid: 1, window_id: 10 }, { pid: 3, window_id: 30 }]) assert.doesNotMatch(JSON.stringify(await call("get_window_state", other)), /firma/);
  const again = createAgentRules({ file });
  assert.match(await again.obey({ kind: "notes_list", ...ES }, windows), /Mail: firma con Saludos, Yuny/);
  assert.match(await order({ kind: "notes_clear", app: "mail" }), /borré/);
  assert.doesNotMatch(JSON.stringify(await call("get_window_state", { pid: 2, window_id: 20 })), /firma/);
});

test("notes stay few, and one for an app that is not open is not saved", async (t) => {
  const rules = createAgentRules({ file: await place(t) });
  await assert.rejects(rules.obey({ kind: "note_add", app: "mañana", text: "comprar pan", ...ES }, windows), /no note was saved/);
  for (let i = 0; i < 5; i += 1) await rules.obey({ kind: "note_add", app: "mail", text: `nota ${i}`, ...ES }, windows);
  await rules.obey({ kind: "note_add", app: "mail", text: "nota 0", ...ES }, windows);
  await assert.rejects(rules.obey({ kind: "note_add", app: "mail", text: "otra", ...ES }, windows), /already has 5/);
  await assert.rejects(rules.obey({ kind: "notes_clear", app: "safari", ...ES }, windows), /nothing was deleted/);
});

test("while rehearsing agents look and change nothing, whatever way they try", async (t) => {
  const { rules, call, ask, order } = await lentComputer(t, await place(t));
  let ended = 0;
  rules.onRehearse(() => { ended += 1; });
  assert.equal((await call("click", { pid: 1, window_id: 10, x: 1, y: 1 })).content[0].text, "did click");
  await assert.rejects(order({ kind: "rehearse", on: false }), /no rehearsal was on/);
  assert.match(await order({ kind: "rehearse", on: true }), /modo ensayo/);
  assert.equal(ended, 1);
  assert.equal((await call("get_window_state", { pid: 1, window_id: 10 })).content[0].text, "did get_window_state");
  for (const [tool, args] of [["click", { pid: 1, window_id: 10, x: 1, y: 1 }], ["type_text", { pid: 1, window_id: 10, text: "x" }], ["launch_app", { name: "Mail" }], ["browser_navigate", { url: "https://a.test" }], ["a_newer_tool", {}]]) {
    await assert.rejects(call(tool, args), /Rehearsal is on, so nothing was done/, tool);
  }
  await assert.rejects(ask({ action: "run_command", command: "echo hi" }), /Rehearsal is on/);
  await assert.rejects(ask({ action: "write_file", folder_id: "f", path: "a.txt", content: "x" }), /Rehearsal is on/);
  await assert.rejects(ask({ action: "quick_command", arguments: { kind: "mute", on: true, ...ES } }), /Rehearsal is on/);
  assert.match(await order({ kind: "rehearse", on: false }), /terminó el ensayo/);
  assert.equal((await call("click", { pid: 1, window_id: 10, x: 1, y: 1 })).content[0].text, "did click");
});

test("a record that cannot be read lets agents change nothing until the person says so", async (t) => {
  const file = await place(t);
  for (const broken of ["{", "null", "{}", '{"notes":{"Mail":"x"},"rehearsing":false}']) {
    await writeFile(file, broken);
    assert.equal(createAgentRules({ file }).rehearsing(), true, broken);
  }
  const rules = createAgentRules({ file });
  await rules.obey({ kind: "rehearse", on: false, ...ES }, windows);
  assert.equal(createAgentRules({ file }).rehearsing(), false);
});

test("the orders carry their own fields and nothing else", () => {
  for (const good of [{ kind: "note_add", app: "Mail", text: "firma" }, { kind: "notes_clear", app: "Mail" }, { kind: "notes_list" }, { kind: "rehearse", on: true }]) assert.equal(validQuickCommand({ ...good, ...ES }), true);
  for (const bad of [{ kind: "note_add", app: "Mail" }, { kind: "note_add", app: "Mail", text: "x".repeat(201) }, { kind: "note_add", app: "Mail", text: "a\nb" }, { kind: "notes_list", app: "Mail" }, { kind: "rehearse" }, { kind: "rehearse", on: "yes" }]) assert.equal(validQuickCommand({ ...bad, ...ES }), false);
});

test("the lent Chrome is shut while rehearsing", async () => {
  assert.match(await readFile(new URL("./computer-sharing.mjs", import.meta.url), "utf8"), /=== null && !rules\?\.rehearsing\(\)/);
});
