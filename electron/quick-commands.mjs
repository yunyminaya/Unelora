import { execFile } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { appLabel, isUnelora, openApps } from "./app-names.mjs";
import { clean, findCleanups, lowDisk, readHealth } from "./computer-care.mjs";
import { isPersonalCommand, personalFields, runPersonalCommand } from "./personal-apps.mjs";
import { isUsageCommand, USAGE_WHEN } from "./app-usage.mjs";
import { isStartupCommand, runStartupCommand } from "./startup-apps.mjs";
import { isScreenCommand, runScreenCommand, screenCommandFields } from "./screen-commands.mjs";
import { closeWindowsProgram, openWindowsApp, openWindowsSite, windowsApps, windowsBattery, windowsMute, windowsPrograms, windowsVolume } from "./windows-system.mjs";

const MAC_APPS = ["/Applications", "/Applications/Utilities", "/System/Applications", "/System/Applications/Utilities", join(homedir(), "Applications")];
/** macOS keeps Safari and Finder outside the folders that list as applications. */
const MAC_SYSTEM_APPS = ["Safari", "Finder"];
const LINUX_APPS = [
  join(homedir(), ".local/share/applications"), "/usr/local/share/applications", "/usr/share/applications", "/var/lib/snapd/desktop/applications",
  "/var/lib/flatpak/exports/share/applications", join(homedir(), ".local/share/flatpak/exports/share/applications"),
];
const OFFER_MS = 10 * 60_000;

const listed = (folder) => { try { return readdirSync(folder).map((name) => join(folder, name)); } catch { return []; } };

/** The names a launcher shows for a freedesktop.org entry, or none when it is not for a person to open. */
export function desktopEntry(path, text) {
  const main = text.split(/^\[(?!Desktop Entry\])/mu)[0] ?? "";
  const value = (key) => new RegExp(`^${key}\\s*=\\s*(.+)$`, "mu").exec(main)?.[1]?.trim();
  if (value("Type") !== "Application" || value("NoDisplay") === "true" || value("Hidden") === "true") return [];
  const id = basename(path, ".desktop");
  return [...new Set([value("Name"), value("Name\\[es\\]")])].filter(Boolean).map((name) => ({ name, id }));
}

function installedApps(platform) {
  if (platform === "darwin") {
    const found = MAC_APPS.flatMap(listed).filter((path) => path.endsWith(".app")).map((path) => basename(path, ".app"));
    return [...MAC_SYSTEM_APPS, ...found].map((name) => ({ name, id: name }));
  }
  return LINUX_APPS.flatMap(listed).filter((path) => path.endsWith(".desktop")).flatMap((path) => {
    try { return desktopEntry(path, readFileSync(path, "utf8")); } catch { return []; }
  });
}

/** Get-StartApps took over 8 s on a Windows Server 2025 runner that had just started. */
const WINDOWS_MS = 25_000;

export const thisComputer = {
  platform: process.platform,
  apps: () => installedApps(process.platform),
  files: (path) => readFileSync(path, "utf8"),
  batteries: () => listed("/sys/class/power_supply").filter((path) => /\/BAT\d+$/u.test(path)),
  listed,
  autostart: join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "autostart"),
  entry: (id) => LINUX_APPS.flatMap(listed).find((path) => basename(path) === `${id}.desktop`),
  run: (command, args, signal, timeoutMs = command === "powershell.exe" ? WINDOWS_MS : 8_000) => new Promise((resolve, reject) => {
    execFile(command, args, { signal, timeout: timeoutMs, windowsHide: true }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
  }),
  health: (run, signal) => readHealth(process.platform, run, signal),
  cleanups: (signal) => findCleanups(process.platform, signal),
  clean,
  now: Date.now,
  offer: null,
};

const plain = (text) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}%+.]+/gu, " ").replace(/\.(?=\s|$)/gu, " ").replace(/\s+/g, " ").trim();

const SPANISH_APPS = {
  calculadora: "calculator", notas: "notes", "ajustes del sistema": "system settings", ajustes: "system settings", "configuracion del sistema": "system settings",
  fotos: "photos", musica: "music", correo: "mail", mensajes: "messages", calendario: "calendar", recordatorios: "reminders", mapas: "maps", contactos: "contacts",
  reloj: "clock", tiempo: "weather", "vista previa": "preview", chrome: "google chrome", word: "microsoft word", excel: "microsoft excel", powerpoint: "microsoft powerpoint",
};

/** The installed app a name means, by its exact name only: "Safari" is one, "Safari and search for shoes" is not. */
export function installedApp(name, apps) {
  const named = (wanted) => apps.find((app) => plain(app.name) === wanted);
  const known = (wanted) => named(wanted) ?? (Object.hasOwn(SPANISH_APPS, wanted) ? named(SPANISH_APPS[wanted]) : undefined);
  const said = plain(name);
  return known(said) ?? known(said.replace(/^(?:la|el|las|los|mi|mis) /u, ""));
}

const SITE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){1,4}(?:com|org|net|edu|gov|es|mx|us|uk|ar|co|cl|pe|ve|cu|do|pr|ec|uy|br|eu|fr|de|it|io|ai|app|dev|tv|info|shop|store|online|me)$/u;
const SITE_PATH = /^(?:\/[A-Za-z0-9_-]{1,60}){0,5}\/?$/u;
/** The https address of a site said by its domain and a plain path, so no other scheme, query or file can be opened. */
export function websiteAddress(name) {
  const said = String(name);
  const slash = said.includes("/") ? said.indexOf("/") : said.length;
  const host = said.slice(0, slash).toLowerCase();
  const path = said.slice(slash);
  return said.length <= 100 && SITE.test(host) && SITE_PATH.test(path) ? `https://${host}${path || "/"}` : undefined;
}
const EMAIL = /^[a-z0-9](?:[a-z0-9._+-]{0,62}[a-z0-9])?@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){1,4}[a-z]{2,24}$/u;

const KINDS = new Set(["battery", "health", "space", "volume", "mute", "open", "close", "scroll", "shortcut", "type", "click", "pointer", "keys", "draft", "only_app", "all_apps", "note_add", "notes_clear", "notes_list", "rehearse",
  "agenda", "event_add", "reminders_list", "reminder_add", "contact_find", "mac_note_add", "mac_notes_find", "startup_add", "startup_remove", "startup_list", "usage", "usage_count", "usage_clear"]);
const NOTE_CHARS = 200;
const percent = (value, low) => value === undefined || (Number.isInteger(value) && value >= low && value <= 100);

const appName = (value) => typeof value === "string" && value.length > 0 && value.length <= 120;

/** Security: a lent computer runs only what passes here, so each kind names its own few fields and nothing else. */
export function validQuickCommand(command) {
  if (!command || typeof command !== "object" || Array.isArray(command) || !KINDS.has(command.kind) || !["es", "en"].includes(command.language)) return false;
  const only = (...keys) => Object.keys(command).every((key) => key === "kind" || key === "language" || keys.includes(key));
  if (isPersonalCommand(command)) {
    const fields = personalFields(command);
    return fields !== null && only(...fields);
  }
  switch (command.kind) {
    case "usage": return only("when") && USAGE_WHEN.has(command.when);
    case "usage_count": return only("on") && typeof command.on === "boolean";
    case "startup_add":
    case "startup_remove": return only("app") && appName(command.app);
    case "volume": return only("to", "by") && percent(command.to, 0) && percent(command.by, -100) && (command.to === undefined) !== (command.by === undefined);
    case "mute": return only("on") && typeof command.on === "boolean";
    case "space": return only("confirm") && typeof command.confirm === "boolean";
    case "only_app":
    case "notes_clear":
    case "open":
    case "close": return only("app") && appName(command.app);
    case "draft": return only("to") && typeof command.to === "string" && command.to.length <= 120 && EMAIL.test(command.to);
    case "note_add": return only("app", "text") && appName(command.app) && typeof command.text === "string" && command.text.length > 0 && command.text.length <= NOTE_CHARS && !/\p{Cc}/u.test(command.text);
    case "rehearse": return only("on") && typeof command.on === "boolean";
    case "scroll":
    case "shortcut":
    case "click":
    case "pointer":
    case "keys":
    case "type": {
      const fields = screenCommandFields(command);
      return fields !== null && only(...fields);
    }
    default: return only();
  }
}

const OSASCRIPT = "/usr/bin/osascript";
const SINK = "@DEFAULT_SINK@";

async function setVolume(command, host, signal) {
  if (host.platform === "win32") return windowsVolume(command, host.run, signal);
  const mac = host.platform === "darwin";
  const read = async () => {
    const said = mac ? await host.run(OSASCRIPT, ["-e", "output volume of (get volume settings)"], signal) : await host.run("pactl", ["get-sink-volume", SINK], signal);
    const level = mac ? said.trim() : /(\d{1,3})%/u.exec(said)?.[1];
    if (!level || !/^\d+$/u.test(level)) throw new Error("this sound output has no volume to set");
    return Number(level);
  };
  const wanted = Math.min(100, Math.max(0, command.to ?? await read() + command.by));
  const audible = wanted > 0 && (command.by ?? 1) > 0;
  if (mac) {
    await host.run(OSASCRIPT, ["-e", `set volume output volume ${wanted}${audible ? " without output muted" : ""}`], signal);
  } else {
    await host.run("pactl", ["set-sink-volume", SINK, `${wanted}%`], signal);
    if (audible) await host.run("pactl", ["set-sink-mute", SINK, "0"], signal);
  }
  return read();
}

async function battery(host, signal) {
  if (host.platform === "win32") return windowsBattery(host.run, signal);
  if (host.platform === "darwin") {
    const status = await host.run("/usr/bin/pmset", ["-g", "batt"], signal);
    const level = /(\d{1,3})%/u.exec(status)?.[1];
    if (level === undefined) throw new Error("this computer has no battery");
    return { level, plugged: status.includes("AC Power") };
  }
  const found = host.batteries()[0];
  if (!found) throw new Error("this computer has no battery");
  return { level: host.files(join(found, "capacity")).trim(), plugged: host.files(join(found, "status")).trim() !== "Discharging" };
}

const CLOSE_APP = ["-e", "on run argv", "-e", "if application (item 1 of argv) is running then", "-e", "tell application (item 1 of argv) to quit", "-e", "return \"closed\"", "-e", "end if", "-e", "end run"];

const CLOSED_AFTER_MS = 1_200;

/** The window manager closes a window as its own X does, so an app with unsaved work still asks. */
async function closeOnLinux(said, screen, signal) {
  if (!screen) throw new Error("the screen cannot be controlled here");
  const windows = async () => (await screen("list_windows", {})).windows ?? [];
  const open = await windows();
  const app = installedApp(said, openApps(open))?.id;
  if (!app) throw new Error(`no open app is named "${said}"`);
  if (isUnelora(app)) throw new Error("Unelora cannot close itself");
  for (const one of open.filter(({ app_name }) => app_name === app)) {
    await screen("hotkey", { pid: one.pid, window_id: one.window_id, delivery_mode: "foreground", keys: ["alt", "f4"] });
  }
  await delay(CLOSED_AFTER_MS, undefined, { signal });
  return { name: appLabel(app), closed: !(await windows()).some(({ app_name }) => app_name === app) };
}

async function closeOnWindows(said, host, signal) {
  const app = installedApp(said, await windowsPrograms(host.run, signal))?.id;
  if (!app) throw new Error(`no open app is named "${said}"`);
  if (isUnelora(app)) throw new Error("Unelora cannot close itself");
  // Explorer is also the desktop, and closing that one asks to turn the computer off.
  if (/^explorer\.exe$/iu.test(app)) throw new Error("File Explorer is closed window by window");
  return { name: appLabel(app), closed: await closeWindowsProgram(app, host.run, signal) };
}

/** Carries out one command on this computer and returns the words that answer it. A rejection means nothing was said.
 * `screen` is asked for only by a screen command. */
export async function runQuickCommand(command, signal, host = thisComputer, screen) {
  if (!validQuickCommand(command)) throw new Error("unknown quick command");
  if (isScreenCommand(command)) {
    if (!screen) throw new Error("the screen cannot be controlled here");
    return runScreenCommand(command, screen, host.platform);
  }
  const windows = host.platform === "win32";
  if (host.platform !== "darwin" && host.platform !== "linux" && !windows) throw new Error("this quick command does not run on this system yet");
  if (isPersonalCommand(command)) return runPersonalCommand(command, host, signal);
  if (isUsageCommand(command)) throw new Error("nothing is counted here: this works only on a computer lent from its Unelora app");
  const apps = async () => (windows ? windowsApps(host.run, signal) : host.apps());
  if (isStartupCommand(command)) {
    const app = command.kind === "startup_list" ? undefined : installedApp(command.app, await apps());
    if (!app && command.kind !== "startup_list") throw new Error(`no installed app is named "${command.app}"`);
    return runStartupCommand(command, app, host, signal);
  }
  const es = command.language === "es";
  const say = (spanish, english) => (es ? spanish : english);
  const mac = host.platform === "darwin";
  const [la, the, del] = mac ? ["la Mac", "the Mac", "de la Mac"] : ["la computadora", "the computer", "de la computadora"];
  const size = (bytes) => `${new Intl.NumberFormat(es ? "es-US" : "en-US", { maximumFractionDigits: 1 }).format(bytes / 1e9)} GB`;
  const openAddress = async (address) => {
    if (mac) await host.run("/usr/bin/open", [address], signal);
    else if (windows) await openWindowsSite(address, host.run, signal);
    else await host.run("xdg-open", [address], signal);
  };
  switch (command.kind) {
    case "draft":
      await openAddress(`mailto:${command.to}`);
      return say(`Listo: abrí un correo nuevo para ${command.to}. No lo envié.`, `Done: I started an email to ${command.to}. I did not send it.`);
    case "battery": {
      const { level, plugged } = await battery(host, signal);
      const La = la[0].toUpperCase() + la.slice(1);
      return say(`${La} tiene ${level} % de batería${plugged ? " y está enchufada" : ""}.`, `The ${mac ? "Mac" : "computer"} is at ${level}%${plugged ? " and plugged in" : ""}.`);
    }
    case "volume": {
      const level = await setVolume(command, host, signal);
      return say(`Listo: el volumen ${del} está al ${level} %.`, `Done: ${the}'s volume is at ${level}%.`);
    }
    case "mute":
      if (mac) await host.run(OSASCRIPT, ["-e", `set volume output muted ${command.on}`], signal);
      else if (windows) await windowsMute(command.on, host.run, signal);
      else await host.run("pactl", ["set-sink-mute", SINK, command.on ? "1" : "0"], signal);
      return command.on ? say(`Listo: ${la} está en silencio.`, `Done: ${the} is muted.`) : say(`Listo: ${la} ya tiene sonido.`, `Done: ${the}'s sound is back on.`);
    case "open": {
      const app = installedApp(command.app, await apps());
      const site = app ? undefined : websiteAddress(command.app);
      if (site) {
        await openAddress(site);
        return say(`Listo: abrí ${command.app}.`, `Done: I opened ${command.app}.`);
      }
      if (!app) throw new Error(`no installed app is named "${command.app}"`);
      if (mac) await host.run("/usr/bin/open", ["-a", app.id], signal);
      else if (windows) await openWindowsApp(app, host.run, signal);
      else await host.run("gtk-launch", [app.id], signal);
      return say(`Listo: abrí ${app.name}.`, `Done: I opened ${app.name}.`);
    }
    case "close": {
      if (!mac) {
        const { name, closed } = windows ? await closeOnWindows(command.app, host, signal) : await closeOnLinux(command.app, screen, signal);
        return closed ? say(`Listo: cerré ${name}.`, `Done: I closed ${name}.`)
          : say(`Le pedí a ${name} que se cierre, pero sigue abierta. Mira la pantalla: puede que pregunte si guardar.`, `I asked ${name} to close, but it is still open. Look at the screen: it may be asking to save.`);
      }
      const app = installedApp(command.app, host.apps());
      if (!app) throw new Error(`no installed app is named "${command.app}"`);
      if (app.name === "Unelora") throw new Error("Unelora cannot close itself");
      const closed = (await host.run(OSASCRIPT, [...CLOSE_APP, app.id], signal)).includes("closed");
      return closed ? say(`Listo: le pedí a ${app.name} que se cierre. Si tiene algo sin guardar, te preguntará en la pantalla.`, `Done: I asked ${app.name} to quit. If it has unsaved work, it asks on the screen.`)
        : say(`${app.name} ya estaba cerrada.`, `${app.name} was already closed.`);
    }
    case "health": {
      const health = await host.health(host.run, signal);
      const low = lowDisk(health);
      const memory = health.memoryFree === undefined ? undefined : Math.round(health.memoryFree * 100);
      const busy = health.load >= 1.5;
      const days = Math.floor(health.upSeconds / 86_400);
      return es ? [
        `Disco: quedan ${size(health.freeBytes)} de ${size(health.totalBytes)}${low && windows ? ". Queda poco" : low ? ". Queda poco: di «libera espacio» y te muestro qué se puede borrar" : ""}.`,
        memory === undefined ? "" : `Memoria libre: ${memory} %.`,
        health.load === undefined ? "" : busy ? "Está muy ocupada ahora mismo." : "No está sobrecargada.",
        days > 0 ? `Lleva ${days} ${days === 1 ? "día" : "días"} encendida.` : "",
      ].filter(Boolean).join(" ") : [
        `Disk: ${size(health.freeBytes)} free of ${size(health.totalBytes)}${low && windows ? ". That is low" : low ? ". That is low: say \"free up space\" and I'll show what can go" : ""}.`,
        memory === undefined ? "" : `Free memory: ${memory}%.`,
        health.load === undefined ? "" : busy ? "It is very busy right now." : "It is not overloaded.",
        days > 0 ? `It has been on for ${days} ${days === 1 ? "day" : "days"}.` : "",
      ].filter(Boolean).join(" ");
    }
    case "space": {
      if (windows) throw new Error("freeing space does not run on Windows yet");
      const offer = host.offer;
      if (command.confirm && offer && host.now() - offer.at < OFFER_MS) {
        host.offer = null;
        const gone = await host.clean(offer.cleanups, signal);
        const { freeBytes } = await host.health(host.run, signal);
        return say(`Listo: borré ${size(gone)}. Ahora quedan ${size(freeBytes)} libres.`, `Done: I deleted ${size(gone)}. ${size(freeBytes)} are free now.`);
      }
      const cleanups = await host.cleanups(signal);
      const total = cleanups.reduce((sum, one) => sum + one.bytes, 0);
      if (total < 5e7) return say(`No encontré nada que valga la pena borrar sin tocar tus archivos en ${la}.`, `I found nothing worth deleting on ${the} without touching your files.`);
      host.offer = { at: host.now(), cleanups };
      const names = cleanups.map((one) => `${one.name} (${size(one.bytes)})`).join(", ");
      return say(
        `Puedo liberar ${size(total)} en ${la}: descargas guardadas de programas que llevan semanas sin usarse: ${names}. Se vuelven a bajar solas si hacen falta. No toco tus documentos ni la papelera. Para borrarlas, di «sí, libera espacio».`,
        `I can free ${size(total)} on ${the}: downloads that programs kept and have not used for weeks: ${names}. They download again if needed. Your documents and the trash stay as they are. To delete them, say "yes, free up space".`);
    }
  }
  throw new Error("unknown quick command");
}
