import { installedApp, runQuickCommand, thisComputer, type CommandHost, type ComputerCommand } from "../../electron/quick-commands.mjs";
import { allowsTool } from "../../shared/tool-scope.ts";
import type { SendTurnInput } from "../contracts.ts";
import { hostTimeZone } from "../turn-clock.ts";
import type { QuickReplay, ReplayRequest } from "./dispatch.ts";
import { personTextRequest } from "./rules.ts";

type Language = "es" | "en";
type ClockCommand = { kind: "time"; language: Language } | { kind: "date"; language: Language };
export type QuickCommand = ClockCommand | ComputerCommand;

export interface QuickClock { now(): number; timeZone(): string }
/** The one computer the person of this turn lends to this server, when it takes quick commands. */
export type LentComputer = (command: ComputerCommand, signal: AbortSignal) => Promise<string>;

const MAC = String.raw`(?: (?:de|en) (?:la |mi |el )?(?:mac|computadora|ordenador|equipo)| (?:on|of) (?:the |my )?(?:mac|computer))?`;
const YOUR_ES = String.raw`(?:la |mi |el )?(?:mac|computadora|ordenador|equipo)`;
const YOUR_EN = String.raw`(?:the |my )?(?:mac|computer)`;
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
  rule(`(?:como esta|que tal esta|como anda|revisa) ${YOUR_ES}`, () => ({ kind: "health", language: "es" })),
  rule(`cuanto (?:espacio|disco)(?: libre)? (?:le queda a|queda en|tiene|hay en) ${YOUR_ES}`, () => ({ kind: "health", language: "es" })),
  rule(`how is ${YOUR_EN}(?: doing)?|how much (?:disk )?space (?:does ${YOUR_EN} have|is left on ${YOUR_EN})`, () => ({ kind: "health", language: "en" })),
  rule(`(?:libera|liberar|haz) espacio${MAC}|limpia ${YOUR_ES}`, () => ({ kind: "space", language: "es", confirm: false })),
  rule(`si libera (?:el )?espacio${MAC}`, () => ({ kind: "space", language: "es", confirm: true })),
  rule(`(?:free up|make) (?:some )?space${MAC}|clean up ${YOUR_EN}`, () => ({ kind: "space", language: "en", confirm: false })),
  rule(`yes free up (?:the )?space${MAC}`, () => ({ kind: "space", language: "en", confirm: true })),
  rule(`(?:cierra|cierrame|cerrar) (?:la aplicacion (?:de )?|la app (?:de )?)?(.+?)${MAC}`, (found) => ({ kind: "close", language: "es", app: found[1]! })),
  rule(`(?:close|quit) (?:the )?(.+?)(?: app)?${MAC}`, (found) => ({ kind: "close", language: "en", app: found[1]! })),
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

function tell(command: ClockCommand, clock: QuickClock): string {
  const es = command.language === "es";
  const said = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(es ? "es-US" : "en-US", { ...options, timeZone: clock.timeZone() }).format(clock.now());
  if (command.kind === "date") {
    const date = said({ weekday: "long", day: "numeric", month: "long", year: "numeric" });
    return es ? `Hoy es ${date}.` : `Today is ${date}.`;
  }
  const time = said({ hour: "numeric", minute: "2-digit" });
  return es ? `${time.startsWith("1:") ? "Es la" : "Son las"} ${time.replace(/\.$/u, "")}.` : `It's ${time}.`;
}

export interface QuickDeps { /** Asked only once the words are a command for a computer. */ lent?(): LentComputer | undefined; host?: CommandHost; clock?: QuickClock }

/** A request this server can carry out by itself, when the turn may act on the computer as the AI would. */
export function quickReplay(request: ReplayRequest | null, input: SendTurnInput, { lent, host = thisComputer, clock = { now: Date.now, timeZone: hostTimeZone } }: QuickDeps = {}): QuickReplay | undefined {
  if (!request || request.turnText !== request.message.text || !personTextRequest(request.message)) return undefined;
  const command = quickCommand(request.turnText);
  if (!command) return undefined;
  if (command.kind === "time" || command.kind === "date") return { run: async () => tell(command, clock) };
  if (input.approvalMode !== "full") return undefined;
  if (input.integrations?.localComputer) {
    const mayAct = input.integrations.localComputer.scope === "local-computer" && allowsTool(input.toolScope, { kind: "mcp", server: "computer", name: "launch_app" });
    if (!mayAct || (host.platform !== "darwin" && host.platform !== "linux")) return undefined;
    if ((command.kind === "open" || command.kind === "close") && !installedApp(command.app, host.apps())) return undefined;
    return { run: (signal) => runQuickCommand(command, signal, host) };
  }
  const theirs = allowsTool(input.toolScope, { kind: "mcp", server: "agents", name: "shared_computer" }) ? lent?.() : undefined;
  return theirs && { run: (signal) => theirs(command, signal) };
}
