import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { clean, findCleanups, lowDisk, memoryFree } from "./computer-care.mjs";
import { desktopEntry, installedApp, runQuickCommand, validQuickCommand, websiteAddress } from "./quick-commands.mjs";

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
  await assert.rejects(runQuickCommand({ kind: "close", ...es, app: "calculadora" }, signal, computer("linux").host), /cannot be controlled/);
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
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), "care-")));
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

test("on Linux an app is closed as its own X does, and one that stays open is not called closed", async () => {
  for (const [stays, answer] of [[false, /Listo: cerré firefox/], [true, /sigue abierta/]]) {
    let open = [{ app_name: "firefox", pid: 1, window_id: 2 }, { app_name: "unelora", pid: 3, window_id: 4 }];
    const pressed = [];
    const screen = async (tool, args) => {
      if (tool === "list_windows") return { windows: open };
      pressed.push([args.window_id, args.keys]);
      if (!stays) open = open.filter((one) => one.window_id !== args.window_id);
      return {};
    };
    assert.match(await runQuickCommand({ kind: "close", ...es, app: "firefox" }, signal, computer("linux").host, screen), answer);
    assert.deepEqual(pressed, [[2, ["alt", "f4"]]]);
    await assert.rejects(runQuickCommand({ kind: "close", ...es, app: "unelora" }, signal, computer("linux").host, screen), /cannot close itself/);
    await assert.rejects(runQuickCommand({ kind: "close", ...es, app: "el trato" }, signal, computer("linux").host, screen), /no open app/);
  }
});

function pc(answers) {
  const scripts = [];
  const { host } = computer("win32", { run: async (program, args) => {
    assert.equal(program, "powershell.exe");
    const script = Buffer.from(args.at(-1), "base64").toString("utf16le").split("\n}catch{")[0];
    scripts.push(script);
    return answers.find(([part]) => script.includes(part))?.[1] ?? "";
  } });
  return { scripts, run: (command) => runQuickCommand({ ...es, ...command }, signal, host) };
}

test("on Windows apps open and close by the names people say", async () => {
  const { scripts, run } = pc([["Get-StartApps", '[{"Name":"L\'Equipe","AppID":"a\'b\\u2019c"},{"Name":"Bloc de notas","AppID":"Microsoft.WindowsNotepad_8wekyb3d8bbwe!App"}]'], ["CloseMainWindow", "0\r\n"], ["Get-Process", '["notepad","explorer","Unelora"]']]);
  assert.equal(await run({ kind: "open", app: "bloc de notas" }), "Listo: abrí Bloc de notas.");
  assert.ok(scripts.at(-1).endsWith("Start-Process 'shell:AppsFolder\\Microsoft.WindowsNotepad_8wekyb3d8bbwe!App'"));
  await run({ kind: "open", app: "l equipe" });
  assert.ok(scripts.at(-1).endsWith("'shell:AppsFolder\\a''b\u2019\u2019c'"), "a quote in an app's id stays inside the literal");
  assert.equal(await run({ kind: "close", app: "bloc de notas" }), "Listo: cerré Bloc de notas.");
  await assert.rejects(run({ kind: "close", app: "explorador de archivos" }), /window by window/);
  await assert.rejects(run({ kind: "close", app: "unelora" }), /cannot close itself/);
});

test("on Windows the volume and battery are read back, and nothing is claimed without them", async () => {
  const sound = pc([["[Sound]::Level=", "40"]]);
  assert.equal(await sound.run({ kind: "volume", to: 40 }), "Listo: el volumen de la computadora está al 40 %.");
  await sound.run({ kind: "mute", on: true });
  assert.match(sound.scripts.at(-1), /\[Sound\]::Mute\(\$true\)$/);
  assert.match(await pc([["PowerStatus", '{"none":false,"known":true,"level":71,"plugged":true}']]).run({ kind: "battery" }), /71 % de batería y está enchufada/);
  await assert.rejects(pc([["PowerStatus", '{"none":true,"known":true,"level":100,"plugged":true}']]).run({ kind: "battery" }), /no battery/);
  await assert.rejects(pc([["[Sound]::Level=", "unelora-failed:Element not found."]]).run({ kind: "volume", to: 40 }), /^Error: Windows said: Element not found\.$/);
  await assert.rejects(pc([]).run({ kind: "space", confirm: true }), /not run on Windows/);
});

test("a site opens by its https address alone, with the system's own browser", async () => {
  for (const [bad] of [["file.txt"], ["javascript:alert(1)"], ["amazon.com/x?y"], ["-x.com"], ["a b.com"], ["localhost"], ["127.0.0.1"]]) assert.equal(websiteAddress(bad), undefined, bad);
  assert.equal(websiteAddress("Amazon.com"), "https://amazon.com/");
  for (const platform of ["darwin", "linux", "win32"]) {
    const calls = [];
    const host = { platform, apps: () => [], run: async (program, args) => { calls.push([program, ...(platform === "win32" ? [Buffer.from(args.at(-1), "base64").toString("utf16le")] : args)].join(" ")); return "[]"; } };
    assert.equal(await runQuickCommand({ kind: "open", ...es, app: "amazon.com" }, signal, host), "Listo: abrí amazon.com.");
    assert.match(calls.at(-1), platform === "win32" ? /Start-Process 'https:\/\/amazon\.com\/'/u : /^(?:\/usr\/bin\/open|xdg-open) https:\/\/amazon\.com\/$/u);
  }
});
