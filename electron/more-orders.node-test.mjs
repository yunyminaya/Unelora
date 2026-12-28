import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createAgentRules } from "./agent-rules.mjs";
import { createAppUsage, frontApp } from "./app-usage.mjs";
import { SCRIPT } from "./personal-apps.mjs";
import { runQuickCommand, validQuickCommand } from "./quick-commands.mjs";
import { executeSharedOperation } from "./shared-computer-access.mjs";

const signal = new AbortController().signal;
const ES = { language: "es" };
const folder = (t) => { const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "more-orders-"))); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };
const mac = (answer) => { const asked = []; return { asked, host: { platform: "darwin", apps: () => [{ name: "Safari", id: "Safari" }], run: async (_command, args) => { asked.push(args); return typeof answer === "string" ? answer : JSON.stringify(answer); } } }; };

test("a personal order carries only its own fields", () => {
  assert.ok(validQuickCommand({ kind: "agenda", ...ES, when: "today" }));
  assert.ok(validQuickCommand({ kind: "reminder_add", ...ES, title: "pan" }));
  for (const bad of [{ kind: "agenda", when: "ever" }, { kind: "agenda", when: "__proto__" }, { kind: "event_add", title: "x" }, { kind: "event_add", title: "x", at: "soon" }, { kind: "reminder_add", title: "a\nb" }, { kind: "contact_find", name: "Ana", script: "x" }, { kind: "usage", when: "toString" }, { kind: "startup_add", app: "" }]) {
    assert.equal(validQuickCommand({ ...ES, ...bad }), false, JSON.stringify(bad));
  }
});

test("the agenda is told in order and what the person says never becomes script", async () => {
  const day = mac([{ title: "Dentista", at: new Date(2026, 11, 16, 15).getTime(), allDay: false }, { title: "Feriado", at: new Date(2026, 11, 16).getTime(), allDay: true }]);
  assert.match(await runQuickCommand({ kind: "agenda", ...ES, when: "today" }, signal, day.host), /^Hoy, en el calendario de la Mac: 3:00.p\.\s?m\.: Dentista; todo el día: Feriado\.$/u);
  const name = '"); Application("Finder").delete("x';
  const contact = mac([]);
  await runQuickCommand({ kind: "contact_find", ...ES, name }, signal, contact.host);
  assert.equal(contact.asked[0][3], SCRIPT);
  assert.equal(JSON.parse(contact.asked[0][4]).name, name);
  await assert.rejects(runQuickCommand({ kind: "agenda", ...ES, when: "today" }, signal, { ...day.host, platform: "linux" }), /only on a Mac/);
});

test("the script compiles on a Mac", { skip: process.platform !== "darwin" }, (t) => {
  execFileSync("osacompile", ["-l", "JavaScript", "-o", join(folder(t), "a.scpt"), "-e", SCRIPT]);
});

test("on Linux an app is added to what opens at startup, listed and taken out", async (t) => {
  const dir = folder(t), entry = join(dir, "firefox.desktop"), autostart = join(dir, "config", "autostart");
  writeFileSync(entry, "[Desktop Entry]\nType=Application\nName=Firefox\nExec=firefox\n");
  const { thisComputer } = await import("./quick-commands.mjs");
  const host = { platform: "linux", apps: () => [{ name: "Firefox", id: "firefox" }], entry: () => entry, listed: thisComputer.listed, autostart };
  const order = (command) => runQuickCommand({ ...ES, ...command }, signal, host);
  assert.match(await order({ kind: "startup_list" }), /Ninguna/);
  assert.match(await order({ kind: "startup_add", app: "firefox" }), /Firefox se abrirá/);
  assert.match(await order({ kind: "startup_list" }), /Firefox/);
  assert.match(await order({ kind: "startup_remove", app: "firefox" }), /ya no se abrirá/);
  assert.equal(existsSync(join(autostart, "firefox.desktop")), false);
  await assert.rejects(order({ kind: "startup_remove", app: "firefox" }), /nothing changed/);
  await assert.rejects(order({ kind: "startup_add", app: "otra" }), /no installed app/);
});

test("on a Mac it says the list changed only when it did", async () => {
  assert.match(await runQuickCommand({ kind: "startup_add", ...ES, app: "safari" }, signal, mac("Dropbox\nSafari\n").host), /Safari se abrirá/);
  await assert.rejects(runQuickCommand({ kind: "startup_add", ...ES, app: "safari" }, signal, mac("Dropbox\n").host), /did not change/);
});

test("app minutes are counted only when asked, skip time away and end when told", async (t) => {
  const file = join(folder(t), "usage.json");
  let idle = 0, ticks = 0;
  const at = new Date(2026, 11, 16, 10).getTime();
  const make = () => createAppUsage({ file, idleSeconds: () => idle, front: async () => "Safari", now: () => at, setInterval: () => { ticks += 1; return {}; }, clearInterval: () => {} });
  const usage = make();
  await usage.look();
  assert.equal(existsSync(file), false);
  assert.match(await usage.obey({ kind: "usage", ...ES, when: "today" }), /Todavía no cuento/);
  await usage.obey({ kind: "usage_count", ...ES, on: true });
  assert.equal(ticks, 1);
  for (let i = 0; i < 61; i += 1) await usage.look();
  idle = 600;
  await usage.look();
  assert.equal(await make().obey({ kind: "usage", ...ES, when: "week" }), "En los últimos siete días: Safari, 1 h 1 min.");
  assert.equal(ticks, 2);
  await usage.obey({ kind: "usage_count", ...ES, on: false });
  idle = 0;
  await usage.look();
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { on: false, days: { "2026-12-16": { Safari: 61 } } });
  await usage.obey({ kind: "usage_clear", ...ES });
  assert.equal(existsSync(file), false);
});

test("the app in front is read by name alone", async () => {
  assert.equal(await frontApp("darwin", async (_command, args) => (args[0] === "front" ? "ASN:0x0-0x1:\n" : '"Google Chrome" ASN:0x0-0x1: (in front)\n    bundleID=[ NULL ]\n')), "Google Chrome");
  assert.equal(await frontApp("linux", async (_command, args) => (args[0] === "-root" ? "_NET_ACTIVE_WINDOW(WINDOW): window id # 0x3a00007\n" : 'WM_CLASS(STRING) = "navigator", "firefox"\n')), "firefox");
});

test("private mode keeps the person's apps closed and a rehearsal adds nothing", async (t) => {
  const grant = { enabled: true, computer: true, folders: [] };
  const run = (command, privacy, rules, usage) => executeSharedOperation(grant, { action: "quick_command", arguments: { ...ES, ...command } }, signal, undefined, undefined, privacy, rules, usage);
  await assert.rejects(run({ kind: "agenda", when: "today" }, { assertOff: () => { throw new Error("private"); } }), /private/);
  const rules = createAgentRules({ file: join(folder(t), "rules.json") });
  await rules.obey({ kind: "rehearse", on: true, ...ES });
  await assert.rejects(run({ kind: "reminder_add", title: "pan" }, undefined, rules), /Rehearsal is on/);
  assert.equal((await run({ kind: "usage", when: "today" }, undefined, rules, { obey: async () => "cuenta" })).content[0].text, "cuenta");
});
