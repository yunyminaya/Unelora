import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { clean, findCleanups, lowDisk, memoryFree } from "./computer-care.mjs";
import { desktopEntry, installedApp, runQuickCommand, validQuickCommand } from "./quick-commands.mjs";

const signal = new AbortController().signal;
const es = { language: "es" };

function computer(platform, extra = {}) {
  let volume = 50;
  const calls = [];
  const run = async (command, args) => {
    calls.push([command, ...args].join(" "));
    const set = /^set volume output volume (\d+)/u.exec(args[1] ?? "") ?? (args[0] === "set-sink-volume" ? /^(\d+)%$/u.exec(args[2]) : null);
    if (set) volume = Number(set[1]);
    if (args[0] === "get-sink-volume") return `Volume: front-left: 32768 / ${volume}% / -18 dB`;
    if ((args[1] ?? "").startsWith("output volume")) return `${volume}\n`;
    return command.endsWith("pmset") ? "Now drawing from 'AC Power'\n -InternalBattery-0\t83%; charged" : "";
  };
  return { calls, host: {
    platform, run, now: () => 1_000, offer: null, batteries: () => ["/sys/class/power_supply/BAT0"],
    files: (path) => (path.endsWith("capacity") ? "71\n" : "Discharging\n"),
    apps: () => [{ name: "Calculator", id: platform === "darwin" ? "Calculator" : "org.gnome.Calculator" }, { name: "Unelora", id: "Unelora" }],
    health: async () => ({ freeBytes: 12e9, totalBytes: 995e9, memoryFree: 0.4, load: 0.2, upSeconds: 200_000 }),
    cleanups: async () => [{ name: "npm", bytes: 1.4e9, items: [] }], clean: async () => 1.4e9, ...extra,
  } };
}

test("volume, sound and battery on macOS and Linux", async () => {
  for (const [platform, name, battery] of [["darwin", "la Mac", "83 %"], ["linux", "la computadora", "71 %"]]) {
    const { host, calls } = computer(platform);
    assert.equal(await runQuickCommand({ kind: "volume", ...es, by: 60 }, signal, host), `Listo: el volumen de ${name} está al 100 %.`);
    assert.equal(await runQuickCommand({ kind: "mute", ...es, on: true }, signal, host), `Listo: ${name} está en silencio.`);
    assert.match(await runQuickCommand({ kind: "battery", ...es }, signal, host), new RegExp(battery, "u"));
    assert.ok(calls.some((call) => call.startsWith(platform === "darwin" ? "/usr/bin/osascript" : "pactl set-sink-volume @DEFAULT_SINK@ 100%")));
  }
});

test("an output with no volume is an error, so the AI takes over", async () => {
  await assert.rejects(runQuickCommand({ kind: "volume", ...es, by: 10 }, signal, computer("darwin", { run: async () => "missing value" }).host), /no volume/);
});

test("opens an installed app by its exact or Spanish name, with the system's own launcher", async () => {
  for (const [platform, call] of [["darwin", "/usr/bin/open -a Calculator"], ["linux", "gtk-launch org.gnome.Calculator"]]) {
    const { host, calls } = computer(platform);
    assert.equal(await runQuickCommand({ kind: "open", ...es, app: "la calculadora" }, signal, host), "Listo: abrí Calculator.");
    assert.deepEqual(calls, [call]);
    await assert.rejects(runQuickCommand({ kind: "open", ...es, app: "calculator; rm" }, signal, host), /no installed app/);
  }
  assert.equal(installedApp("constructor", []), undefined);
});

test("asks an app to quit, never Unelora, and leaves Linux to the AI", async () => {
  const { host } = computer("darwin", { run: async () => "closed\n" });
  assert.match(await runQuickCommand({ kind: "close", ...es, app: "calculadora" }, signal, host), /sin guardar/);
  await assert.rejects(runQuickCommand({ kind: "close", ...es, app: "unelora" }, signal, host), /cannot close itself/);
  await assert.rejects(runQuickCommand({ kind: "close", ...es, app: "calculadora" }, signal, computer("linux").host), /only for macOS/);
});

test("deletes only what it showed, only after a yes, and only for ten minutes", async () => {
  const cleaned = [];
  const { host } = computer("darwin", { clean: async (cleanups) => { cleaned.push(cleanups); return 1.4e9; } });
  assert.match(await runQuickCommand({ kind: "space", ...es, confirm: true }, signal, host), /Puedo liberar 1\.4 GB/);
  assert.equal(cleaned.length, 0);
  const shown = host.offer.cleanups;
  host.now = () => 1_000 + 11 * 60_000;
  assert.match(await runQuickCommand({ kind: "space", ...es, confirm: true }, signal, host), /Puedo liberar/);
  assert.equal(cleaned.length, 0);
  assert.notEqual(host.offer.cleanups, shown);
  const offered = host.offer.cleanups;
  assert.match(await runQuickCommand({ kind: "space", ...es, confirm: true }, signal, host), /borré 1\.4 GB/);
  assert.deepEqual(cleaned, [offered]);
  assert.equal(host.offer, null);
});

test("says how the computer is, and that the disk is nearly full", async () => {
  const said = await runQuickCommand({ kind: "health", ...es }, signal, computer("linux").host);
  assert.equal(said, "Disco: quedan 12 GB de 995 GB. Queda poco: di «libera espacio» y te muestro qué se puede borrar. Memoria libre: 40 %. No está sobrecargada. Lleva 2 días encendida.");
  assert.equal(lowDisk({ freeBytes: 60e9, totalBytes: 995e9 }), false);
  assert.equal(memoryFree("linux", "MemTotal:       1000 kB\nMemFree:  10 kB\nMemAvailable:    250 kB\n"), 0.25);
  assert.equal(memoryFree("darwin", "System-wide memory free percentage: 45%"), 0.45);
});

test("accepts a fixed list of commands and nothing beside their own fields", () => {
  assert.equal(validQuickCommand({ kind: "open", ...es, app: "Safari" }), true);
  for (const bad of [null, [], { kind: "shell", ...es }, { kind: "open", ...es, app: "x", args: ["y"] }, { kind: "volume", ...es, to: 101 }, { kind: "volume", ...es }, { kind: "space", ...es }, { kind: "battery", language: "fr" }]) {
    assert.equal(validQuickCommand(bad), false, JSON.stringify(bad));
  }
});

test("reads a Linux launcher entry", () => {
  assert.deepEqual(desktopEntry("/usr/share/applications/org.gnome.Calculator.desktop", "[Desktop Entry]\nType=Application\nName=Calculator\nName[es]=Calculadora\n[Desktop Action x]\nName=Other\n"),
    [{ name: "Calculator", id: "org.gnome.Calculator" }, { name: "Calculadora", id: "org.gnome.Calculator" }]);
  assert.deepEqual(desktopEntry("/a.desktop", "[Desktop Entry]\nType=Application\nName=Hidden\nNoDisplay=true\n"), []);
});

test("cleans old tool downloads, and leaves new ones, links, documents and changed files alone", async () => {
  const now = Date.now();
  const home = realpathSync(mkdtempSync(join(tmpdir(), "care-")));
  const put = (path, days) => {
    const file = join(home, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, Buffer.alloc(2_000_000, 1));
    utimesSync(file, new Date(now - days * 86_400_000), new Date(now - days * 86_400_000));
    return file;
  };
  try {
    const old = put(".npm/_cacache/content/old", 90), changed = put(".npm/_cacache/content/changed", 90), document = put("Documents/report", 900);
    symlinkSync(join(home, "Documents"), join(home, ".npm/_cacache/link"));
    mkdirSync(join(home, ".cache"));
    symlinkSync(join(home, "Documents"), join(home, ".cache/pip"));
    // Writing a file just now moves its ctime to now, so the search is told it is two months later.
    const later = now + 60 * 86_400_000;
    const found = await findCleanups("linux", signal, later, home);
    assert.deepEqual(found.map((one) => [one.name, one.items.map((item) => item.path).sort()]), [["npm", [changed, old]]]);
    assert.deepEqual(await findCleanups("linux", signal, now, home), []);
    found[0].idleBefore = lstatSync(old).ctimeMs + 1;
    await new Promise((resolve) => setTimeout(resolve, 20));
    writeFileSync(changed, "used again");
    assert.ok(await clean(found, signal) >= 2_000_000);
    assert.deepEqual([old, changed, document].map((path) => existsSync(path)), [false, true, true]);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
