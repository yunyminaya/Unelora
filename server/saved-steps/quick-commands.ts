import { installedApp, runQuickCommand, thisComputer, validQuickCommand, websiteAddress, type CommandHost, type ComputerCommand } from "../../electron/quick-commands.mjs";
import { isScreenCommand, type Screen, type ShortcutName } from "../../electron/screen-commands.mjs";
import { allowsTool } from "../../shared/tool-scope.ts";
import type { SendTurnInput } from "../contracts.ts";
import { hostTimeZone } from "../turn-clock.ts";
import type { QuickReplay, ReplayRequest } from "./dispatch.ts";
import { isOutsideCommand, outsideOrder, tellOutside, type OutsideCommand, type WeatherPlaces } from "./outside.ts";
import { personalOrder } from "./personal-orders.ts";
import { openComputerCaller, type LocalComputerSpec } from "./computer-client.ts";
import type { Message } from "../store.ts";
import { personTextRequest } from "./rules.ts";
import { withoutOwnName } from "../own-name.ts";

type Language = "es" | "en";
type ClockCommand = { kind: "time"; language: Language } | { kind: "date"; language: Language };
export type QuickCommand = ClockCommand | OutsideCommand | ComputerCommand;

export interface QuickClock { now(): number; timeZone(): string }
/** The one computer the person of this turn lends to this server, when it takes quick commands. */
export type LentComputer = (command: ComputerCommand, signal: AbortSignal) => Promise<string>;

const MAC = String.raw`(?: (?:de|en) (?:la |mi |el )?(?:mac|computadora|ordenador|equipo)| (?:on|of) (?:the |my )?(?:mac|computer))?`;
const YOUR_ES = String.raw`(?:la |mi |el )?(?:mac|computadora|ordenador|equipo)`;
const YOUR_EN = String.raw`(?:the |my )?(?:mac|computer)`;
const NUMBER = String.raw`(\d{1,3})(?: ?%| por ciento| percent)?`;
const VOLUME_STEP = 10;
const HERE_ES = String.raw`(?: (?:en|de) (?:la |mi |el )?(?:pantalla|navegador|mac|computadora))?`;
const HERE_EN = String.raw`(?: (?:on|in) (?:the |my )?(?:screen|browser|mac|computer))?`;
const PAGES: Record<string, number> = { una: 1, otra: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, one: 1, another: 1, two: 2, three: 3, four: 4, five: 5 };
const FAR = 3;
/** A wheel turned this many notches, in pages of about six. */
const notches = (count: number) => (count <= 2 ? "little" as const : count <= 4 ? "half" as const : Math.round(count / 6));
const pages = (said: string | undefined) => (said === undefined ? 1 : PAGES[said] ?? Number(said));

const STARTING_ES = String.raw`(?:al|cuando) (?:encender|prender|iniciar|arrancar|encienda|prenda|inicie|arranque)(?: (?:la |mi |el )?(?:mac|computadora|ordenador|equipo))?`;
const STARTING_EN = String.raw`(?:when (?:the |my )?(?:mac|computer) (?:starts|turns on)|at startup|at login)`;
const EACH_APP_ES = String.raw`(?:(?:cuanto(?: tiempo)? uso |el uso de |el tiempo de )?(?:cada aplicacion|cada app|cada programa|las aplicaciones|las apps|los programas))`;
const spanOf = (said: string | undefined) => (said === "ayer" || said === "yesterday" ? "yesterday" : said?.endsWith("semana") || said?.endsWith("week") ? "week" : "today");

/** Dictation writes "amazon.com" or "amazon punto com". */
const SITE_SAID = String.raw`([a-z0-9]+(?:(?:\.| punto | dot )[a-z0-9]+){1,4})`;
const site = (said: string) => said.replace(/ (?:punto|dot) /gu, ".");

type Rule = [RegExp, (found: RegExpMatchArray) => QuickCommand];
const rule = (pattern: string, make: Rule[1]): Rule => [new RegExp(`^(?:${pattern})$`, "u"), make];

const shortcut = (name: ShortcutName, es: string, en: string): Rule[] => [
  rule(`(?:${es})${HERE_ES}`, () => ({ kind: "shortcut", language: "es", name })),
  rule(`(?:${en})${HERE_EN}`, () => ({ kind: "shortcut", language: "en", name })),
];
const key = (name: ShortcutName, es: string, en: string) => shortcut(name, `(?:presiona|pulsa|aprieta|oprime|dale a|toca) (?:la tecla |la |el )?(?:de )?(?:${es})`, `(?:press|hit) (?:the )?(?:${en})(?: key)?`);
const scroll = (direction: "up" | "down", es: string, en: string): Rule[] => [
  rule(`(?:${es}) (?:(?:la|esta) )?(?:pagina|pantalla)(?: (un poco|un poquito))?|desliza(?:te)? hacia ${direction === "down" ? "abajo" : "arriba"}(?: (un poco|un poquito))?`,
    (found) => ({ kind: "scroll", language: "es", direction, pages: found[1] ?? found[2] ? "little" : 1 })),
  rule(`(?:${es}) (?:un poco|un poquito|poquito a poco) (?:la|esta) (?:pagina|pantalla)`, () => ({ kind: "scroll", language: "es", direction, pages: "little" })),
  rule(`(?:${es}) media (?:pagina|pantalla)`, () => ({ kind: "scroll", language: "es", direction, pages: "half" })),
  rule(`(?:${es}) (?:mucho|bastante)(?: (?:la|esta) (?:pagina|pantalla))?`, () => ({ kind: "scroll", language: "es", direction, pages: FAR })),
  rule(`(?:${es}) (?:una |la )?(?:pagina|pantalla) (?:entera|completa)`, () => ({ kind: "scroll", language: "es", direction, pages: 1 })),
  rule(`(?:scroll|go) ${en} (?:half (?:a |of a )?(?:page|screen)|a half page)`, () => ({ kind: "scroll", language: "en", direction, pages: "half" })),
  rule(`scroll ${en} a lot`, () => ({ kind: "scroll", language: "en", direction, pages: FAR })),
  rule(`(?:scroll|go) ${en} (?:by )?(?:a|one) (?:(?:full|whole|entire) )?(?:page|screen)`, () => ({ kind: "scroll", language: "en", direction, pages: 1 })),
  rule(`scroll ${en} (?:by )?([1-9]|[1-3]\\d)(?: (?:times|notches|steps|lines))?`, (found) => ({ kind: "scroll", language: "en", direction, pages: notches(Number(found[1])) })),
  rule(`(?:${es}) (una|otra|dos|tres|cuatro|cinco|\\d{1,2}) (?:paginas?|pantallas?)`, (found) => ({ kind: "scroll", language: "es", direction, pages: pages(found[1]) })),
  rule(`(?:scroll|page) ${en}(?: the page)?(?: (a little|a bit|a little bit))?`, (found) => ({ kind: "scroll", language: "en", direction, pages: found[1] ? "little" : 1 })),
  rule(`scroll (?:the page )?(?:a little|a bit|a little bit) ${en}`, () => ({ kind: "scroll", language: "en", direction, pages: "little" })),
  rule(`(?:scroll|go) ${en} (one|another|two|three|four|five|\\d{1,2}) (?:pages?|screens?)`, (found) => ({ kind: "scroll", language: "en", direction, pages: pages(found[1]) })),
];

const RULES: Rule[] = [
  ...scroll("down", "baja|bajame|bajar|bajes", "down"),
  ...scroll("up", "sube|subeme|subir|subas", "up"),
  ...shortcut("next_tab", "(?:(?:pasa|cambia|ve) a )?la siguiente pestana|siguiente pestana", "(?:(?:go|switch) to )?(?:the )?next tab"),
  ...shortcut("previous_tab", "(?:(?:pasa|cambia|ve|vuelve) a )?la pestana anterior|pestana anterior", "(?:(?:go|switch) to )?(?:the )?previous tab"),
  ...shortcut("new_tab", "(?:abre(?:me)? )?(?:una )?(?:nueva pestana|pestana nueva)", "(?:open )?(?:a )?new tab"),
  ...shortcut("zoom_in", "(?:acerca|agranda|amplia) la (?:pantalla|pagina|vista)|haz zoom", "zoom in"),
  ...shortcut("zoom_out", "(?:aleja|achica|reduce) la (?:pantalla|pagina|vista)|quita el zoom", "zoom out"),
  ...shortcut("back", "(?:vuelve|regresa|ve) a la pagina anterior|pagina anterior", "go back (?:a|one) page"),
  ...shortcut("forward", "(?:pasa|ve|avanza) a la pagina siguiente", "go forward (?:a|one) page"),
  ...shortcut("reload", "(?:recarga|refresca|actualiza) (?:la|esta) pagina", "(?:reload|refresh) (?:the|this) page"),
  ...shortcut("find", "(?:abre la busqueda|busca|buscar) en (?:la|esta) pagina|abre la barra de busqueda", "(?:(?:open|show) (?:the )?)?find (?:bar|(?:on|in) (?:the|this) page)|search (?:on )?(?:the|this) page"),
  ...shortcut("close_tab", "cierra (?:la|esta) pestana", "close (?:the|this) tab"),
  ...shortcut("reopen_tab", "(?:vuelve a abrir|reabre|recupera) la (?:ultima )?pestana(?: cerrada)?", "reopen (?:the )?(?:last |closed )?tab"),
  ...shortcut("top", "(?:ve|sube|vuelve) (?:al principio|al inicio|arriba del todo)(?: de la pagina)?", "(?:go|scroll) to the top(?: of the page)?"),
  ...shortcut("bottom", "(?:ve|baja) (?:al final|hasta abajo|abajo del todo)(?: de la pagina)?", "(?:go|scroll) to the bottom(?: of the page)?"),
  ...shortcut("copy", "copia (?:lo seleccionado|la seleccion|lo que esta seleccionado)", "copy the selection"),
  ...shortcut("paste", "pega (?:lo copiado|lo que copiaste|aqui|ahi)", "paste (?:it )?here"),
  ...shortcut("select_all", "selecciona(?:lo)? todo", "select (?:all|everything)"),
  ...shortcut("save", "guarda (?:el|este) (?:documento|archivo)|guarda los cambios", "save (?:the|this) (?:document|file)|save the changes"),
  ...shortcut("cut", "corta (?:lo seleccionado|la seleccion|lo que esta seleccionado)", "cut the selection"),
  ...shortcut("full_screen", "(?:pon(?:lo|la)?(?: en)? |sal de (?:la )?|quita (?:la )?)?pantalla completa", "(?:go |enter |exit |leave )?(?:to )?full ?screen"),
  ...shortcut("minimize", "minimiza (?:la|esta) ventana|minimizala", "minimize (?:the|this) window"),
  ...key("enter", "enter|intro", "enter|return"),
  ...key("escape", "escape|esc", "escape|esc"),
  ...key("tab", "tabulador|tab", "tab"),
  ...key("space", "espacio|barra espaciadora", "space|space bar"),
  ...key("arrow_up", "flecha (?:de |hacia )?arriba", "up arrow"),
  ...key("arrow_down", "flecha (?:de |hacia )?abajo", "down arrow"),
  ...key("arrow_left", "flecha (?:de |a |hacia )?(?:la )?izquierda", "left arrow"),
  ...key("arrow_right", "flecha (?:de |a |hacia )?(?:la )?derecha", "right arrow"),
  rule("(?:rehaz|rehacer)(?: lo ultimo)? en (?:la |mi )?(?:pantalla|mac|computadora)", () => ({ kind: "shortcut", language: "es", name: "redo" })),
  rule("redo(?: that)? (?:on|in) (?:the |my )?(?:screen|mac|computer)", () => ({ kind: "shortcut", language: "en", name: "redo" })),
  rule("(?:deshaz|deshacer)(?: lo ultimo)? en (?:la |mi )?(?:pantalla|mac|computadora)", () => ({ kind: "shortcut", language: "es", name: "undo" })),
  rule("undo(?: that)? (?:on|in) (?:the |my )?(?:screen|mac|computer)", () => ({ kind: "shortcut", language: "en", name: "undo" })),
  rule("(?:solo (?:mira|usa|ve|mires|uses|veas)|(?:mira|usa|ve|mires|uses|veas) (?:solo|solamente|unicamente)|trabaja (?:solo|solamente|unicamente) (?:en|con)|modo privado (?:en|con|solo)|(?:pon|activa) el modo privado (?:en|con|para)|(?:puedes )?ver (?:solo|solamente|unicamente)|no mires nada mas que) (.+)",
    (found) => ({ kind: "only_app", language: "es", app: found[1]! })),
  rule("(?:only look at|look only at|look at only|only use|use only|private mode (?:in|for|with)|turn on private mode (?:in|for|with)) (.+)", (found) => ({ kind: "only_app", language: "en", app: found[1]! })),
  rule("(?:quita|apaga|desactiva|termina|sal del?|salte del?)(?: el)? modo privado|(?:ya puedes )?(?:ver|verlo|mirar|mira) todo (?:otra vez|de nuevo)|ya puedes ver(?:lo)? todo", () => ({ kind: "all_apps", language: "es" })),
  rule("(?:turn off|end|leave|stop) private mode|(?:you can )?(?:see|look at) everything again", () => ({ kind: "all_apps", language: "en" })),
  rule("(?:(?:pon|activa|empieza|inicia|entra en)(?: el| en)? )?modo ensayo|(?:haz|empieza) (?:un|el) ensayo|(?:solo )?dime (?:solo )?(?:lo )?que harias sin tocar nada|ensaya sin tocar nada", () => ({ kind: "rehearse", language: "es", on: true })),
  rule("(?:quita|apaga|desactiva|termina|acaba|sal del?)(?: el)? (?:modo )?ensayo|(?:ya puedes )?hacerlo de verdad|ahora hazlo de verdad|hazlo de verdad", () => ({ kind: "rehearse", language: "es", on: false })),
  rule("(?:(?:turn on|start|enter) )?rehearsal mode|start (?:a|the) rehearsal|(?:only|just) tell me what you would do", () => ({ kind: "rehearse", language: "en", on: true })),
  rule("(?:turn off|end|stop|leave)(?: the)? rehearsal(?: mode)?|do it for real", () => ({ kind: "rehearse", language: "en", on: false })),
  rule("(?:que notas (?:hay|tienes) (?:de|para) las aplicaciones|(?:lee|dime|lista) las notas (?:de|para) las aplicaciones)", () => ({ kind: "notes_list", language: "es" })),
  rule("(?:what notes do you have for (?:the )?apps|(?:read|list) (?:the )?app notes)", () => ({ kind: "notes_list", language: "en" })),
  rule("(?:borra|quita|olvida) las notas (?:de|para) (.+)", (found) => ({ kind: "notes_clear", language: "es", app: found[1]! })),
  rule("(?:delete|clear|forget) the (?:agent )?notes for (.+)", (found) => ({ kind: "notes_clear", language: "en", app: found[1]! })),
  rule(`(?:ya )?no (?:abras|abrir|inicies) (?:mas )?(.+?) (?:${STARTING_ES})|(?:(?:haz|quiero) que )?(.+?) (?:ya )?no se abra (?:${STARTING_ES})|(?:quita|saca) (.+?) del (?:inicio|arranque)${MAC}`, (found) => ({ kind: "startup_remove", language: "es", app: (found[1] ?? found[2] ?? found[3])! })),
  rule(`(?:quiero que )?(?:abre|abreme|abras|abrir|inicia) (.+?) (?:${STARTING_ES})|(?:(?:haz|quiero) que )?(.+?) se abra (?:${STARTING_ES})|(?:pon|agrega|anade) (.+?) (?:al inicio|en el arranque|para que se abra al encender)${MAC}`, (found) => ({ kind: "startup_add", language: "es", app: (found[1] ?? found[2] ?? found[3])! })),
  rule(`(?:que|cuales) (?:aplicaciones |programas |apps )?se abren? (?:${STARTING_ES})`, () => ({ kind: "startup_list", language: "es" })),
  rule(`(?:open|start) (.+?) (?:${STARTING_EN})`, (found) => ({ kind: "startup_add", language: "en", app: found[1]! })),
  rule(`(?:do not|don t|stop) (?:open|opening|start|starting) (.+?) (?:${STARTING_EN})`, (found) => ({ kind: "startup_remove", language: "en", app: found[1]! })),
  rule(`(?:what|which) (?:apps |programs )?(?:opens?|starts?) (?:${STARTING_EN})`, () => ({ kind: "startup_list", language: "en" })),
  rule(`(?:empieza a contar|cuenta|comienza a contar) (?:${EACH_APP_ES})`, () => ({ kind: "usage_count", language: "es", on: true })),
  rule(`(?:deja de contar|no cuentes(?: mas)?|para de contar) (?:${EACH_APP_ES})`, () => ({ kind: "usage_count", language: "es", on: false })),
  rule(`(?:borra|olvida) (?:la cuenta|el tiempo|el uso) de (?:${EACH_APP_ES})`, () => ({ kind: "usage_clear", language: "es" })),
  rule(`(?:cuanto(?: tiempo)? (?:use|uso|he usado)|dime cuanto(?: tiempo)? (?:use|uso|he usado)) (?:${EACH_APP_ES})(?: (hoy|ayer|esta semana))?|(?:que|cuales) (?:aplicaciones|programas|apps) (?:use|uso|he usado) mas(?: (hoy|ayer|esta semana))?`, (found) => ({ kind: "usage", language: "es", when: spanOf(found[1] ?? found[2]) })),
  rule("(?:start counting|count) (?:the )?apps", () => ({ kind: "usage_count", language: "en", on: true })),
  rule("stop counting (?:the )?apps", () => ({ kind: "usage_count", language: "en", on: false })),
  rule("(?:delete|clear) (?:the |my )?app (?:usage|time)", () => ({ kind: "usage_clear", language: "en" })),
  rule("(?:how long (?:have i used|did i use) each app|what apps did i use (?:the )?most)(?: (today|yesterday|this week))?", (found) => ({ kind: "usage", language: "en", when: spanOf(found[1]) })),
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
  rule(`(?:abre(?:me)?|abrir|ve|vete|entra|metete) (?:(?:a|en) )?(?:(?:la|el) )?(?:(?:pagina|sitio)(?: web)? (?:de )?)?${SITE_SAID}${MAC}`, (found) => ({ kind: "open", language: "es", app: site(found[1]!) })),
  rule(`(?:open|go to) (?:the )?(?:(?:site|website|page) )?${SITE_SAID}${MAC}`, (found) => ({ kind: "open", language: "en", app: site(found[1]!) })),
  rule(`(?:cierra|cierrame|cerrar) (?:la aplicacion (?:de )?|la app (?:de )?)?(.+?)${MAC}`, (found) => ({ kind: "close", language: "es", app: found[1]! })),
  rule(`(?:close|quit) (?:the )?(.+?)(?: app)?${MAC}`, (found) => ({ kind: "close", language: "en", app: found[1]! })),
  rule(`(?:abre|abreme|abrir) (?:la aplicacion (?:de )?|la app (?:de )?)?(.+?)${MAC}`, (found) => ({ kind: "open", language: "es", app: found[1]! })),
  rule(`(?:open|launch) (?:the )?(.+?)(?: app)?${MAC}`, (found) => ({ kind: "open", language: "en", app: found[1]! })),
];

const MODIFIER_SAID: Record<string, "cmd" | "ctrl" | "alt" | "shift"> = { comando: "cmd", command: "cmd", cmd: "cmd", control: "ctrl", ctrl: "ctrl", opcion: "alt", option: "alt", alt: "alt", mayuscula: "shift", mayusculas: "shift", shift: "shift" };
const COMBINATION = new RegExp(`^(presiona|pulsa|aprieta|oprime|press|hit) ((?:(?:${Object.keys(MODIFIER_SAID).join("|")})(?: mas | plus | y | \\+ |\\+| )){1,3})(?:la |the )?([a-z0-9])(?: key)?$`, "u");
function combination(said: string): QuickCommand | undefined {
  const found = COMBINATION.exec(said);
  if (!found) return undefined;
  const modifiers = found[2]!.split(/[ +]+/u).flatMap((one) => (Object.hasOwn(MODIFIER_SAID, one) ? [MODIFIER_SAID[one]!] : []));
  return { kind: "keys", language: /^(?:press|hit)$/u.test(found[1]!) ? "en" : "es", modifiers: [...new Set(modifiers)], key: found[3]! };
}

const POINTED: Rule[] = [
  rule("(?:haz |da |dale )?(?:un )?(?:doble click?|click? doble)(?: (?:aqui|ahi|alli))?", () => ({ kind: "pointer", language: "es", button: "double" })),
  rule("(?:haz |da |dale )?(?:un )?click? derecho(?: (?:aqui|ahi|alli))?", () => ({ kind: "pointer", language: "es", button: "right" })),
  rule("(?:haz |da |dale )(?:un )?click?(?: (?:aqui|ahi|alli))?|clic", () => ({ kind: "pointer", language: "es", button: "left" })),
  rule("double click(?: (?:here|there|it|that))?", () => ({ kind: "pointer", language: "en", button: "double" })),
  rule("right click(?: (?:here|there|it|that))?", () => ({ kind: "pointer", language: "en", button: "right" })),
  rule("click(?: (?:here|there|it|that))?", () => ({ kind: "pointer", language: "en", button: "left" })),
];

/** An address keeps its slashes, capitals and at sign, so it is read from the request itself. */
function addressed(text: string): QuickCommand | undefined {
  const site = /^\s*(abre(?:me)?|abrir|ve a|entra a|open|go to)\s+(?:https:\/\/)?(\S+\/\S*?)[.!]?\s*$/iu.exec(text);
  if (site && websiteAddress(site[2]!)) return { kind: "open", language: /^(?:open|go)/iu.test(site[1]!) ? "en" : "es", app: site[2]! };
  const mail = /^\s*(?:(abre|empieza|prep[aá]ra(?:me)?|crea)\s+(?:un\s+)?(?:correo|email|borrador)(?:\s+nuevo)?\s+(?:para|a)|(?:open|start|draft)\s+(?:an?\s+)?(?:new\s+)?(?:email|mail|draft)\s+(?:to|for)|open\s+mailto:)\s*(.+?)[.!]?\s*$/iu.exec(text);
  const to = mail?.[2]!.toLowerCase().replace(/\s+(?:arroba|at)\s+/u, "@").replace(/\s+(?:punto|dot)\s+/gu, ".");
  return to ? { kind: "draft", language: mail![1] ? "es" : "en", to } : undefined;
}

const LEADING = /^\s*(?:(?:oye|ok|okay|bueno|ahora|por\s+favor|porfa|please|now)[,\s]+)+/iu;
const POLITE = /^(?:(?:oye|oiga|eh|em|este|a ver|vale|pues|um|uh|well|so|ok|okay|bueno|ahora|hola|hey|elora|unelora|por favor|porfa|please|me puedes|puedes|podrias|quiero que|necesito que|can you|could you|now) )+|(?: (?:por favor|porfa|please|ahora|gracias|thanks|now|elora|unelora))+$/gu;

function plain(text: string): string {
  const words = text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}%+.]+/gu, " ").replace(/\.(?=\s|$)/gu, " ");
  return words.replace(/\s+/g, " ").trim().replace(POLITE, "").trim();
}

/** People wrap an order in talk: "muévete y ábreme Safari ya", "quiero que me abras Safari". */
const OPENS = "abre|abreme|abras|abrir|abrirme|abrieras|abra";
const CLOSES = "cierra|cierrame|cierres|cerrar|cerrarme|cerraras|cierre";
const URGING = new RegExp(String.raw`^(?:(?:dale|vamos|venga|anda|andale|ve|vete|corre|mueve|muevete|apurate|rapido|mira|hazme el favor|haz el favor|hazme un favor|me haces el favor|podrias|puedes|quiero|quisiera|necesito)(?: (?:y|a|de|que))? )*(?:me )?(${OPENS}|${CLOSES}) (?:me )?(.+)$`, "u");
const HURRY = /(?: (?:ya|ahora mismo|ya mismo|rapido|rapidito|enseguida|de una vez))+$/u;
/** "Quiero abrir una cuenta" names no app. */
const NOT_AN_APP = /^(?:una?|unos|unas|otr[oa]s?|algun[oa]?|algo|eso|esto) ?/u;
function ordered(said: string): string {
  const found = URGING.exec(said);
  if (!found) return said;
  const what = found[2]!.replace(HURRY, "").replace(POLITE, "");
  if (!what || NOT_AN_APP.test(`${what} `)) return said;
  return `${new RegExp(`^(?:${OPENS})$`, "u").test(found[1]!) ? "abre" : "cierra"} ${what}`;
}

/** Words to type keep their accents and capitals, so they are read from the request itself. A place to type them has
 * to be named: "escribe un resumen" asks the agent to write one. */
function typed(text: string, placed = true): QuickCommand | undefined {
  const place = String.raw`(?:ah[ií]|aqu[ií]|(?:en|on|in) (?:la |mi |el |the |my )?(?:pantalla|mac|computadora|screen|computer))`;
  const found = new RegExp(String.raw`^\s*(escribe|teclea|type)\s+(.+?)\s+(?:${place}|here|there)[.!]?\s*$`, "iu").exec(text)
    ?? (placed ? /^\s*(escribe|teclea|type)\s+(["“«'].+["”»'])[.!]?\s*$/iu : /^\s*(escribe|teclea|type)\s+(.+?)[.!]?\s*$/iu).exec(text);
  if (!found) return undefined;
  const said = found[2]!;
  const quoted = /^["“«'](.+)["”»']$/u.exec(said)?.[1];
  if (!quoted && /^(?:una?|el|la|los|las|mi|lo|algo|an?|the|my|some|something)\s|[,;:]|\s(?:y|luego|and|then)\s/iu.test(`${said} `)) return undefined;
  return { kind: "type", language: /^type$/iu.test(found[1]!) ? "en" : "es", text: quoted ?? said };
}

const CLICKS: ReadonlyArray<[RegExp, Language]> = [
  [/^\s*(?:haz(?:le)?|dale|da)\s+(?:un\s+)?clic?k?\s+(?:en|a|al|sobre)\s+(?:(?:el|la|los|las)\s+)?(?:(?:bot[oó]n|enlace|pesta[ñn]a|opci[oó]n)\s+(?:de\s+|que\s+dice\s+)?)?(.+?)[.!]?\s*$/iu, "es"],
  [/^\s*(?:toca|presiona|pulsa|aprieta|oprime)\s+(?:el\s+bot[oó]n|el\s+enlace|la\s+opci[oó]n)\s+(?:de\s+|que\s+dice\s+)?(.+?)[.!]?\s*$/iu, "es"],
  [/^\s*click\s+(?:on\s+)?(?:the\s+)?(.+?)(?:\s+(?:button|link|tab))?[.!]?\s*$/iu, "en"],
  [/^\s*(?:press|tap)\s+the\s+(.+?)\s+(?:button|link)[.!]?\s*$/iu, "en"],
];
const IN_PLACE = /\s+(?:en|de|on|in)\s+(?:la\s+|mi\s+|el\s+|the\s+|my\s+)?(?:pantalla|mac|computadora|screen|computer)$/iu;
/** Words that join a second request to the first, which is then work for the AI. */
const MORE_TO_DO = /[,;:]|\s(?:y|e|luego|despu[eé]s|and|then)\s/iu;

/** Dictation drops the comma before a second order: "abre mt5 busca estrategias". */
const SECOND_ORDER = new RegExp(String.raw`\s(?:(?:abre|busca|aprende|gana|saca|analiza|estudia|investiga|revisa|opera|practica|prueba|compra|vende|escribe|crea|prepara|manda|envia|responde|contesta|lee|resume|traduce|descarga|sube|baja|borra|guarda|copia|pega|edita|corta|graba|publica|organiza|ordena|calcula|llena|rellena|entra|mira|encuentra|consigue|instala|configura|arregla|cambia|agrega|llama|reserva|cierra|muestra|cuenta|termina|sigue)(?:r|me|lo|la|le|los|las)?|haz(?:me|lo|la)?|hacer|pon(?:me|le|lo|la)?|poner|dime|ve a|search|learn|find|analyze|write|create|make|tell|buy|sell|trade|read|send|reply|download|upload|delete|save|copy|edit|record|publish|check|fix|install|show|look for)\s`, "u");
const LONGEST_APP_NAME = 5;
const namesMoreThanAnApp = (command: QuickCommand): boolean =>
  (command.kind === "open" || command.kind === "close") && (MORE_TO_DO.test(command.app) || SECOND_ORDER.test(`${command.app} `) || command.app.split(" ").length > LONGEST_APP_NAME);

/** A button keeps the accents it is written with; "aquí" names none. */
function clicked(text: string): QuickCommand | undefined {
  for (const [pattern, language] of CLICKS) {
    const name = pattern.exec(text)?.[1]?.replace(IN_PLACE, "").replace(/^["“«'](.+)["”»']$/u, "$1");
    if (!name) continue;
    if (MORE_TO_DO.test(name) || /^(?:aqu[ií]|ah[ií]|all[ií]|eso|esto|[eé]l|here|there|it|this|that)$/iu.test(name) || name.split(/\s+/u).length > 6) return undefined;
    return { kind: "click", language, name };
  }
  return undefined;
}

const NOTES: ReadonlyArray<[RegExp, Language]> = [
  [/^\s*(?:(?:anota|apunta)\s+para|nota\s+para)\s+([^:]{1,60}?)(?:\s*:\s*|\s+que\s+)(.+?)\s*$/iu, "es"],
  [/^\s*(?:cuando|siempre\s+que)\s+(?:uses|usen|est[eé]s\s+en|est[eé]n\s+en)\s+(.{1,60}?),?\s+(?:recuerda|recuerden|acu[eé]rdate\s+de)\s+(.+?)\s*$/iu, "es"],
  [/^\s*note\s+for\s+([^:]{1,60}?)\s*:\s*(.+?)\s*$/iu, "en"],
  [/^\s*(?:when|whenever)\s+(?:you\s+use|you\s+are\s+in|you['’]re\s+in|using)\s+(.{1,60}?),?\s+remember\s+(?:to\s+)?(.+?)\s*$/iu, "en"],
];

/** A note keeps the person's own accents and capitals, so it is read from the request itself. */
function noted(text: string): QuickCommand | undefined {
  for (const [pattern, language] of NOTES) {
    const found = pattern.exec(text);
    const command: QuickCommand | undefined = found ? { kind: "note_add", language, app: found[1]!, text: found[2]! } : undefined;
    if (command && validQuickCommand(command)) return command;
  }
  return undefined;
}

const SERVER_CLOCK: QuickClock = { now: Date.now, timeZone: hostTimeZone };

/** The whole request must be one of these commands: anything more is for the AI. */
export function quickCommand(text: string, clock: QuickClock = SERVER_CLOCK): QuickCommand | undefined {
  if (text.length > 300 || text.trim().includes("\n")) return undefined;
  const note = noted(text);
  if (note) return note;
  const personal = personalOrder(text.replace(LEADING, ""), clock);
  if (personal) return validQuickCommand(personal) ? personal : undefined;
  if (text.length > 120) return undefined;
  const address = addressed(text.replace(LEADING, ""));
  if (address && validQuickCommand(address)) return address;
  const typing = typed(text.replace(LEADING, ""));
  if (typing) return typing;
  const pressed = clicked(text.replace(LEADING, ""));
  if (pressed && validQuickCommand(pressed)) return pressed;
  const said = ordered(plain(text));
  const keys = combination(said);
  if (keys) return validQuickCommand(keys) ? keys : undefined;
  for (const [pattern, make] of POINTED) {
    const found = said.match(pattern);
    if (found) return make(found);
  }
  const outside = outsideOrder(said);
  if (outside) return outside;
  for (const [pattern, make] of RULES) {
    const found = said.match(pattern);
    if (!found) continue;
    const made = make(found);
    const command = made.kind === "open" || made.kind === "close" ? { ...made, app: named(made.app) } : made;
    return command.kind === "time" || command.kind === "date" || (!isOutsideCommand(command) && validQuickCommand(command)) ? command : undefined;
  }
  return undefined;
}

/** Dictation writes "MetaTrader 5" many ways, none of them the name of the app. */
const METATRADER = /^(?:(?:el|la|mi) )?(?:meta ?trader|meta|mt|eme te)(?: ?(4|5|cuatro|cinco|four|five))?$/u;
function named(app: string): string {
  const found = METATRADER.exec(app);
  if (!found || /^(?:(?:el|la|mi) )?(?:meta|mt|eme te)$/u.test(app)) return app;
  return /^(?:4|cuatro|four)$/u.test(found[1] ?? "") ? "metatrader 4" : "metatrader 5";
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

async function onScreen(computer: LocalComputerSpec, signal: AbortSignal, act: (screen: Screen) => Promise<string>): Promise<string> {
  const caller = await openComputerCaller(computer, signal);
  try {
    return await act(async (tool, args) => {
      const outcome = await caller.call(tool, args, signal);
      if (!outcome.ok) throw new Error(outcome.error);
      return outcome.structured;
    });
  } finally {
    await caller.close();
  }
}

/** Words spoken in a call are the person's own, as typed ones are. */
const saidAloud = (message: Message): Message => (message.via === "call" ? { ...message, via: undefined } : message);

/** Orders that hold agents back, guide them or count minutes on the lent computer, so they need no approval to act. */
const SETS_LIMITS = new Set<QuickCommand["kind"]>(["only_app", "all_apps", "note_add", "notes_clear", "notes_list", "rehearse", "usage", "usage_count", "usage_clear"]);
/** With no lent computer these words ask the agent for something else: "anota para mañana: comprar pan". */
const alsoOrdinary = (command: QuickCommand) => command.kind === "note_add" || command.kind === "notes_clear" || (command.kind === "rehearse" && !command.on);

/** How long after an order on the screen a few words alone still speak of it. */
const AGAIN_MS = 60_000;
type ScreenOrder = Extract<QuickCommand, { kind: "scroll" | "shortcut" | "click" | "pointer" | "keys" | "type" | "open" }>;
const isScreenOrder = (command: QuickCommand): command is ScreenOrder => command.kind === "open" || isScreenCommand(command as ComputerCommand);
const latest = new Map<string, { at: number; command: ScreenOrder }>();

const SHORT: Rule[] = [
  ...shortcut("zoom_in", "acerca|acercate|acercalo|mas grande", "closer|bigger"),
  ...shortcut("zoom_out", "aleja|alejate|alejalo|mas pequeno", "smaller"),
  ...shortcut("back", "(?:(?:vuelve|ve|regresa) (?:para |hacia )?)?atras|vuelve|regresa", "(?:go )?back"),
  ...shortcut("reload", "recarga|refresca|actualiza", "reload|refresh"),
  ...shortcut("forward", "(?:ve|avanza|pasa) (?:hacia |para )?adelante", "go forward"),
  ...shortcut("undo", "deshaz(?:lo)?(?: (?:eso|lo ultimo))?|deshacer", "undo(?: (?:that|it|this))?"),
  ...shortcut("redo", "rehaz(?:lo)?(?: (?:eso|lo ultimo))?|rehacer", "redo(?: (?:that|it|this))?"),
  ...shortcut("copy", "copia(?:lo)?|copiar", "copy(?: (?:that|it|this))?"),
  ...shortcut("cut", "corta(?:lo)?|cortar", "cut(?: (?:that|it|this))?"),
  ...shortcut("paste", "pega(?:lo)?|pegar", "paste(?: (?:that|it))?"),
  ...shortcut("save", "guarda(?:lo)?|guardar", "save(?: (?:that|it|this))?"),
  ...shortcut("find", "buscar", "find"),
  rule("otra pagina|una pagina mas", () => ({ kind: "scroll", language: "es", direction: "down", pages: 1 })),
  rule("(?:another|one more|next) (?:full )?(?:page|screen)", () => ({ kind: "scroll", language: "en", direction: "down", pages: 1 })),
  rule("(?:baja|bajale|bajar) (?:un poco|un poquito)(?: mas)?", () => ({ kind: "scroll", language: "es", direction: "down", pages: "little" })),
  rule("(?:sube|subele|subir) (?:un poco|un poquito)(?: mas)?", () => ({ kind: "scroll", language: "es", direction: "up", pages: "little" })),
  rule("baja|abajo|mas abajo", () => ({ kind: "scroll", language: "es", direction: "down", pages: 1 })),
  rule("sube|arriba|mas arriba", () => ({ kind: "scroll", language: "es", direction: "up", pages: 1 })),
  rule("down|scroll", () => ({ kind: "scroll", language: "en", direction: "down", pages: 1 })),
  rule("up", () => ({ kind: "scroll", language: "en", direction: "up", pages: 1 })),
];

/** "Otra vez", "recarga" or "baja un poco" right after an order on the screen; at any other time the words are for the AI. */
function following(text: string, threadId: string, now: number): QuickCommand | undefined {
  const last = latest.get(threadId);
  if (!last || now - last.at > AGAIN_MS) return undefined;
  const said = plain(text);
  if (last.command.kind === "scroll") {
    if (/^(?:otra vez|de nuevo|una vez mas|mas|otra pagina|una pagina mas|another page|one more page|another(?: one)?|sigue|sigue (?:bajando|subiendo)|again|once more|more|keep going|keep scrolling)$/u.test(said)) return last.command;
    if (/^(?:un poco mas|un poquito mas|a little more|a bit more)$/u.test(said)) return { ...last.command, pages: "little" };
  }
  const words = typed(text, false);
  if (words) return words;
  for (const [pattern, make] of SHORT) {
    const found = said.match(pattern);
    if (found) return make(found);
  }
  return undefined;
}

/** Whether these words are an order Unelora carries out by itself. */
export function needsNoAi(text: string, name?: string): boolean {
  const command = quickCommand(withoutOwnName(text, name));
  return command !== undefined && !namesMoreThanAnApp(command);
}

export interface QuickDeps { /** What the person calls this bot. */ name?: string; /** Asked only once the words are a command for a computer. */ lent?(): LentComputer | undefined; host?: CommandHost; clock?: QuickClock; places?: WeatherPlaces }

/** A request this server can carry out by itself, when the turn may act on the computer as the AI would. */
export function quickReplay(request: ReplayRequest | null, input: SendTurnInput, { name, lent, host = thisComputer, clock = SERVER_CLOCK, places }: QuickDeps = {}): QuickReplay | undefined {
  if (!request || request.turnText !== request.message.text || !personTextRequest(saidAloud(request.message))) return undefined;
  const words = withoutOwnName(request.turnText, name);
  const command = quickCommand(words, clock) ?? following(words, input.threadId, clock.now());
  if (!command) return undefined;
  const remembering = async (answer: Promise<string>) => {
    const said = await answer;
    if (isScreenOrder(command)) latest.set(input.threadId, { at: clock.now(), command });
    return said;
  };
  if (command.kind === "time" || command.kind === "date") return { run: async () => tell(command, clock) };
  if (isOutsideCommand(command)) {
    if (command.kind === "weather" && !command.place && !places?.get(request.botId)) return undefined;
    return { run: (signal) => tellOutside(command, request.botId, signal, places) };
  }
  if (SETS_LIMITS.has(command.kind)) {
    const theirs = lent?.();
    if (!theirs && alsoOrdinary(command)) return undefined;
    return { run: async (signal) => {
      if (!theirs) throw new Error("it was NOT changed: this works only on one computer lent to this server and online now. Tell the person so");
      return theirs(command, signal);
    } };
  }
  if (input.approvalMode !== "full") return undefined;
  const asksForMore = namesMoreThanAnApp(command);
  if (input.integrations?.localComputer) {
    const mayAct = input.integrations.localComputer.scope === "local-computer" && allowsTool(input.toolScope, { kind: "mcp", server: "computer", name: "launch_app" });
    if (!mayAct || !["darwin", "linux", "win32"].includes(host.platform)) return undefined;
    // Windows lists its apps only by asking it, so there the order itself finds out.
    if (host.platform !== "win32" && (command.kind === "open" || command.kind === "close") && !installedApp(command.app, host.apps()) && !(command.kind === "open" && websiteAddress(command.app))) return undefined;
    if (host.platform === "win32" && asksForMore) return undefined;
    const computer = input.integrations.localComputer;
    return { run: (signal) => remembering(isScreenCommand(command) ? onScreen(computer, signal, (screen) => runQuickCommand(command, signal, host, screen)) : runQuickCommand(command, signal, host)) };
  }
  const theirs = !asksForMore && allowsTool(input.toolScope, { kind: "mcp", server: "agents", name: "shared_computer" }) ? lent?.() : undefined;
  return theirs && { run: (signal) => remembering(theirs(command, signal)) };
}
