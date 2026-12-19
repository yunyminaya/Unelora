import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { windowsStartup } from "./windows-system.mjs";

const KINDS = new Set(["startup_add", "startup_remove", "startup_list"]);
export const isStartupCommand = (command) => KINDS.has(command?.kind);

const MAC = String.raw`on run argv
tell application "System Events"
if item 1 of argv is "add" then
if not (exists login item (item 2 of argv)) then make login item at end with properties {path:(POSIX path of (path to application (item 2 of argv))), hidden:false}
else if item 1 of argv is "remove" then
if exists login item (item 2 of argv) then delete login item (item 2 of argv)
end if
set text item delimiters to linefeed
return (name of every login item) as text
end tell
end run`;

function onLinux(host, app) {
  const names = () => host.listed(host.autostart).filter((path) => path.endsWith(".desktop")).flatMap((path) => {
    const text = readFileSync(path, "utf8");
    return /^(?:Hidden\s*=\s*true|X-GNOME-Autostart-enabled\s*=\s*false)\s*$/mu.test(text) ? [] : [/^Name\s*=\s*(.+)$/mu.exec(text)?.[1]?.trim() ?? basename(path, ".desktop")];
  });
  const file = app && join(host.autostart, `${app.id}.desktop`);
  return {
    list: async () => names(),
    add: async () => { mkdirSync(host.autostart, { recursive: true }); writeFileSync(file, readFileSync(host.entry(app.id), "utf8")); return names(); },
    remove: async () => {
      if (!existsSync(file)) throw new Error(`nothing changed: ${app.name} is not one the person set to open at startup`);
      rmSync(file);
      return names();
    },
  };
}

const onMac = (host, app, signal) => {
  const ask = async (what) => (await host.run("/usr/bin/osascript", ["-e", MAC, what, app?.name ?? ""], signal, 40_000)).split("\n").map((name) => name.trim()).filter(Boolean);
  return { list: () => ask("list"), add: () => ask("add"), remove: () => ask("remove") };
};

/** `app` is the installed app the command names; none for the list. */
export async function runStartupCommand(command, app, host, signal) {
  const startup = host.platform === "darwin" ? onMac(host, app, signal) : host.platform === "win32" ? windowsStartup(app, host.run, signal) : onLinux(host, app);
  const es = command.language === "es";
  if (command.kind === "startup_list") {
    const names = await startup.list();
    if (!names.length) return es ? "Ninguna aplicación está puesta para abrirse al encender la computadora." : "No app is set to open when the computer starts.";
    return `${es ? "Al encender la computadora se abren" : "These open when the computer starts"}: ${names.slice(0, 20).join(", ")}.`;
  }
  const adds = command.kind === "startup_add";
  const there = (await (adds ? startup.add() : startup.remove())).some((name) => name.toLowerCase() === app.name.toLowerCase());
  if (there !== adds) throw new Error(`the startup list did not change for ${app.name}`);
  if (adds) return es ? `Listo: ${app.name} se abrirá al encender la computadora.` : `Done: ${app.name} will open when the computer starts.`;
  return es ? `Listo: ${app.name} ya no se abrirá al encender la computadora.` : `Done: ${app.name} will no longer open when the computer starts.`;
}
