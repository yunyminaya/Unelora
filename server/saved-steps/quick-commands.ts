import { execFile } from "node:child_process";
import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { allowsTool } from "../../shared/tool-scope.ts";
import type { SendTurnInput } from "../contracts.ts";
import { hostTimeZone } from "../turn-clock.ts";
import type { QuickReplay, ReplayRequest } from "./dispatch.ts";
import { personTextRequest } from "./rules.ts";

type Language = "es" | "en";
export type QuickCommand =
  | { kind: "time" | "date" | "battery"; language: Language }
  | { kind: "volume"; language: Language; to?: number; by?: number }
  | { kind: "mute"; language: Language; on: boolean }
  | { kind: "open"; language: Language; app: string };

export interface QuickHost {
  platform: NodeJS.Platform;
  now(): number;
  timeZone(): string;
  apps(): string[];
  run(command: string, args: string[], signal: AbortSignal): Promise<string>;
}

const MAC = String.raw`(?: (?:de|en) (?:la |mi |el )?(?:mac|computadora|ordenador|equipo)| (?:on|of) (?:the |my )?(?:mac|computer))?`;
const NUMBER = String.raw`(\d{1,3})(?: ?%| por ciento| percent)?`;
const VOLUME_STEP = 10;

type Rule = [RegExp, (found: RegExpMatchArray) => QuickCommand];
const rule = (pattern: string, make: Rule[1]): Rule => [new RegExp(`^(?:${pattern})$`, "u"), make];
const RULES: Rule[] = [
  rule("que hora es|dime la hora|que hora tienes", () => ({ kind: "time", language: "es" })),
  rule("what time is it|what s the time|tell me the time", () => ({ kind: "time", language: "en" })),
  rule("que dia es(?: hoy)?|que fecha es(?: hoy)?|a que estamos(?: hoy)?|dime la fecha", () => ({ kind: "date", language: "es" })),
  rule("what day is it(?: today)?|what s the date(?: today)?|what s today s date", () => ({ kind: "date", language: "en" })),
  rule("(?:cuanta bateria (?:le queda a|tiene|queda en) |bateria de |como esta la bateria de )(?:la |mi |el )?(?:mac|computadora|ordenador|equipo)", () => ({ kind: "battery", language: "es" })),
  rule("(?:how much battery does (?:the|my) (?:mac|computer) have|(?:mac|computer) battery)", () => ({ kind: "battery", language: "en" })),
  rule(`(?:pon|ponme|deja|sube|baja|ajusta) el volumen${MAC} (?:a|al|en) ${NUMBER}|volumen(?: al?)? ${NUMBER}`, (found) => ({ kind: "volume", language: "es", to: Number(found[1] ?? found[2]) })),
  rule(`(?:set|turn|put)(?: up| down)? the volume${MAC} (?:to|at) ${NUMBER}|volume(?: to| at)? ${NUMBER}`, (found) => ({ kind: "volume", language: "en", to: Number(found[1] ?? found[2]) })),
  rule(`(?:sube|subele|subir)(?: el| al)? volumen${MAC}`, () => ({ kind: "volume", language: "es", by: VOLUME_STEP })),
  rule(`(?:baja|bajale|bajar)(?: el| al)? volumen${MAC}`, () => ({ kind: "volume", language: "es", by: -VOLUME_STEP })),
  rule(`turn up the volume${MAC}|turn the volume up${MAC}|volume up`, () => ({ kind: "volume", language: "en", by: VOLUME_STEP })),
  rule(`turn down the volume${MAC}|turn the volume down${MAC}|volume down`, () => ({ kind: "volume", language: "en", by: -VOLUME_STEP })),
  rule("(?:silencia|quitale el sonido a|quita el sonido de) (?:la |mi |el )?(?:mac|computadora|ordenador|equipo)", () => ({ kind: "mute", language: "es", on: true })),
  rule("(?:activa|pon|devuelve) el sonido (?:de|en|a) (?:la |mi |el )?(?:mac|computadora|ordenador|equipo)", () => ({ kind: "mute", language: "es", on: false })),
  rule("mute (?:the |my )?(?:mac|computer)", () => ({ kind: "mute", language: "en", on: true })),
  rule("unmute (?:the |my )?(?:mac|computer)", () => ({ kind: "mute", language: "en", on: false })),
  rule(`(?:abre|abreme|abrir) (?:la aplicacion (?:de )?|la app (?:de )?)?(.+?)${MAC}`, (found) => ({ kind: "open", language: "es", app: found[1]! })),
  rule(`(?:open|launch) (?:the )?(.+?)(?: app)?${MAC}`, (found) => ({ kind: "open", language: "en", app: found[1]! })),
];

const POLITE = /^(?:(?:oye|hola|hey|elora|unelora|por favor|please|puedes|can you|could you) )+|(?: (?:por favor|please|gracias|thanks|elora|unelora))+$/gu;

function plain(text: string): string {
  const words = text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}%+.]+/gu, " ").replace(/\.(?=\s|$)/gu, " ");
  return words.replace(/\s+/g, " ").trim().replace(POLITE, "").trim();
}

/** The whole request must be one of these commands: anything more is for the AI. */
export function quickCommand(text: string): QuickCommand | undefined {
  if (text.length > 120 || text.trim().includes("\n")) return undefined;
  const said = plain(text);
  for (const [pattern, make] of RULES) {
    const found = said.match(pattern);
    if (!found) continue;
    const command = make(found);
    return command.kind === "volume" && command.to !== undefined && command.to > 100 ? undefined : command;
  }
  return undefined;
}

const SPANISH_APPS: Record<string, string> = {
  calculadora: "calculator", notas: "notes", "ajustes del sistema": "system settings", ajustes: "system settings", "configuracion del sistema": "system settings",
  fotos: "photos", musica: "music", correo: "mail", mensajes: "messages", calendario: "calendar", recordatorios: "reminders", mapas: "maps", contactos: "contacts",
  reloj: "clock", tiempo: "weather", "vista previa": "preview", chrome: "google chrome", word: "microsoft word", excel: "microsoft excel", powerpoint: "microsoft powerpoint",
};

/** The installed app a name means, by its exact name only: "Safari" is one, "Safari and search for shoes" is not. */
export function installedApp(name: string, apps: readonly string[]): string | undefined {
  const named = (wanted: string) => apps.find((app) => plain(app) === wanted);
  const known = (wanted: string) => named(wanted) ?? (SPANISH_APPS[wanted] === undefined ? undefined : named(SPANISH_APPS[wanted]));
  return known(name) ?? known(name.replace(/^(?:la|el|las|los|mi|mis) /u, ""));
}

const APP_FOLDERS = ["/Applications", "/Applications/Utilities", "/System/Applications", "/System/Applications/Utilities", join(homedir(), "Applications")];

/** macOS keeps Safari and Finder outside the folders that list as applications. */
const SYSTEM_APPS = ["Safari", "Finder"];

export const macHost: QuickHost = {
  platform: process.platform,
  now: Date.now,
  timeZone: hostTimeZone,
  apps() {
    const listed = APP_FOLDERS.flatMap((folder) => {
      try { return readdirSync(folder); } catch { return []; }
    });
    return [...SYSTEM_APPS, ...listed.filter((name) => name.endsWith(".app")).map((name) => name.slice(0, -".app".length))];
  },
  run: (command, args, signal) => new Promise((resolve, reject) => {
    execFile(command, args, { signal, timeout: 8_000 }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
  }),
};

const say = (language: Language, es: string, en: string) => (language === "es" ? es : en);

async function volume(command: Extract<QuickCommand, { kind: "volume" }>, host: QuickHost, signal: AbortSignal): Promise<string> {
  const read = async () => {
    const level = Number((await host.run("/usr/bin/osascript", ["-e", "output volume of (get volume settings)"], signal)).trim() || "x");
    if (!Number.isInteger(level)) throw new Error("this sound output has no volume to set");
    return level;
  };
  const before = await read();
  const wanted = Math.min(100, Math.max(0, command.to ?? before + (command.by ?? 0)));
  const unmuted = wanted > 0 && (command.by ?? 1) > 0 ? " without output muted" : "";
  await host.run("/usr/bin/osascript", ["-e", `set volume output volume ${wanted}${unmuted}`], signal);
  const now = await read();
  return say(command.language, `Listo: el volumen de la Mac está al ${now} %.`, `Done: the Mac's volume is at ${now}%.`);
}

async function answer(command: QuickCommand, host: QuickHost, signal: AbortSignal): Promise<string> {
  const { language } = command;
  const clock = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(language === "es" ? "es-US" : "en-US", { ...options, timeZone: host.timeZone() }).format(host.now());
  switch (command.kind) {
    case "time": {
      const time = clock({ hour: "numeric", minute: "2-digit" });
      return say(language, `${time.startsWith("1:") ? "Es la" : "Son las"} ${time.replace(/\.$/u, "")}.`, `It's ${time}.`);
    }
    case "date": {
      const date = clock({ weekday: "long", day: "numeric", month: "long", year: "numeric" });
      return say(language, `Hoy es ${date}.`, `Today is ${date}.`);
    }
    case "battery": {
      const status = await host.run("/usr/bin/pmset", ["-g", "batt"], signal);
      const level = /(\d{1,3})%/.exec(status)?.[1];
      if (level === undefined) throw new Error("this Mac has no battery");
      const plugged = status.includes("AC Power");
      return say(language, `La Mac tiene ${level} % de batería${plugged ? " y está enchufada" : ""}.`, `The Mac is at ${level}%${plugged ? " and plugged in" : ""}.`);
    }
    case "volume": return volume(command, host, signal);
    case "mute":
      await host.run("/usr/bin/osascript", ["-e", `set volume output muted ${command.on}`], signal);
      return command.on ? say(language, "Listo: la Mac está en silencio.", "Done: the Mac is muted.")
        : say(language, "Listo: la Mac ya tiene sonido.", "Done: the Mac's sound is back on.");
    case "open":
      await host.run("/usr/bin/open", ["-a", command.app], signal);
      return say(language, `Listo: abrí ${command.app}.`, `Done: I opened ${command.app}.`);
  }
}

/** A request this server can carry out by itself, when the turn may act on this computer as the AI would. */
export function quickReplay(request: ReplayRequest | null, input: SendTurnInput, host: QuickHost = macHost): QuickReplay | undefined {
  if (!request || request.turnText !== request.message.text || !personTextRequest(request.message)) return undefined;
  const command = quickCommand(request.turnText);
  if (!command) return undefined;
  if (command.kind !== "time" && command.kind !== "date") {
    const mayAct = host.platform === "darwin" && input.approvalMode === "full" && input.integrations?.localComputer?.scope === "local-computer"
      && allowsTool(input.toolScope, { kind: "mcp", server: "computer", name: "launch_app" });
    if (!mayAct) return undefined;
  }
  if (command.kind !== "open") return { run: (signal) => answer(command, host, signal) };
  const app = installedApp(command.app, host.apps());
  return app === undefined ? undefined : { run: (signal) => answer({ ...command, app }, host, signal) };
}
