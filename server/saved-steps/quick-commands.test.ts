import { describe, expect, it, vi } from "vitest";
import type { CommandHost } from "../../electron/quick-commands.mjs";
import type { SendTurnInput } from "../contracts.ts";
import type { Message } from "../store.ts";
import type { ReplayRequest } from "./dispatch.ts";
import { needsNoAi, quickCommand, quickReplay } from "./quick-commands.ts";

const APPS = ["Safari", "Calculator"].map((name) => ({ name, id: name }));
const COMPUTER = { command: "c", args: [], env: {}, platform: "darwin" as const, scope: "local-computer" as const };
const INPUT: SendTurnInput = { threadId: "t", botId: "b", text: "", approvalMode: "full", integrations: { localComputer: COMPUTER } };
const AWAY: SendTurnInput = { ...INPUT, integrations: {} };
const clock = { now: () => Date.UTC(2026, 11, 15, 18, 5), timeZone: () => "America/New_York" };
const asked = (text: string, message: Partial<Message> = {}): ReplayRequest =>
  ({ botId: "b", message: { id: "m", at: 1, role: "user", kind: "text", text, ...message }, turnText: text, placePicked: false });
const signal = new AbortController().signal;

function mac(platform: NodeJS.Platform = "darwin") {
  const run = vi.fn(async () => "40\n");
  const host = { platform, apps: () => APPS, run } as Partial<CommandHost> as CommandHost;
  return { host, run };
}

describe("what counts as a quick command", () => {
  it.each([
    ["¿Qué hora es?", { kind: "time", language: "es" }],
    ["Oye, sube el volumen por favor", { kind: "volume", language: "es", by: 10 }],
    ["Pon el volumen de la Mac al 40 %", { kind: "volume", language: "es", to: 40 }],
    ["Set the volume to 30%", { kind: "volume", language: "en", to: 30 }],
    ["Silencia la computadora", { kind: "mute", language: "es", on: true }],
    ["Abre Safari en la Mac", { kind: "open", language: "es", app: "safari" }],
    ["¿Cuánta batería tiene la Mac?", { kind: "battery", language: "es" }],
    ["¿Cómo está mi Mac?", { kind: "health", language: "es" }],
    ["How much space does my computer have?", { kind: "health", language: "en" }],
    ["Libera espacio en la Mac", { kind: "space", language: "es", confirm: false }],
    ["Sí, libera espacio", { kind: "space", language: "es", confirm: true }],
    ["Yes, free up space", { kind: "space", language: "en", confirm: true }],
    ["Cierra Safari", { kind: "close", language: "es", app: "safari" }],
    ["Abre Meta cinco", { kind: "open", language: "es", app: "metatrader 5" }],
    ["Abre MT5", { kind: "open", language: "es", app: "metatrader 5" }],
    ["Ábreme Meta Trader", { kind: "open", language: "es", app: "metatrader 5" }],
    ["Cierra MetaTrader cuatro", { kind: "close", language: "es", app: "metatrader 4" }],
    ["Abre Meta", { kind: "open", language: "es", app: "meta" }],
  ])("%s", (text, command) => { expect(quickCommand(text)).toEqual(command); });

  it.each([
    ["Presiona Enter", "enter"], ["Pulsa la tecla escape", "escape"], ["press the down arrow", "arrow_down"], ["dale a la barra espaciadora", "space"],
    ["Cierra la pestaña", "close_tab"], ["Baja hasta abajo", "bottom"], ["ve al principio de la página", "top"], ["Selecciona todo", "select_all"],
    ["Copia lo seleccionado", "copy"], ["pega aquí", "paste"], ["Guarda el documento", "save"], ["rehaz en la pantalla", "redo"],
  ])("the key or shortcut in: %s", (text, name) => { expect(quickCommand(text)).toMatchObject({ kind: "shortcut", name }); });

  it.each([
    ["Haz clic en Iniciar sesión", "Iniciar sesión"], ["Oye, dale clic al botón de «Buscar»", "Buscar"], ["Toca el botón Siguiente en la pantalla", "Siguiente"],
    ["haz un click en la pestaña Detalles.", "Detalles"], ["Click on the Next button", "Next"], ["press the Search button", "Search"],
  ])("the button in: %s", (text, name) => { expect(quickCommand(text)).toMatchObject({ kind: "click", name }); });

  it.each(["Haz clic en Guardar y luego cierra la ventana", "toca la guitarra", "Presiona al cliente para que pague", "copia esto", "guarda esto en mis notas", "otra vez", "un poco más"])(
    "more than one press, or none, is for the AI: %s", (text) => { expect(quickCommand(text)).toBeUndefined(); });

  it.each(["¿Qué hora es en Madrid?", "Sube el volumen y abre Safari y busca zapatos en oferta para mañana", "Pon el volumen al 400", "No subas el volumen", "Sube el volumen\nde ventas", "Analiza el volumen de ventas", "Sí", "¿Cómo está mi mamá?", "Libera espacio en el calendario", "Cierra el trato con el cliente", "No liberes espacio"])(
    "leaves to the AI: %s", (text) => { expect(quickReplay(asked(text), INPUT, { host: mac().host })).toBeUndefined(); });
});

describe("websites and short words", () => {
  it.each([
    ["Abre amazon.com", "es", "amazon.com"], ["Ve a amazon punto com", "es", "amazon.com"], ["entra en la página de Google.com.mx", "es", "google.com.mx"],
    ["Abre Amazon.com en la Mac.", "es", "amazon.com"], ["go to news dot example dot org", "en", "news.example.org"], ["open the website unelora.com", "en", "unelora.com"],
  ])("the site in: %s", (text, language, app) => { expect(quickCommand(text)).toEqual({ kind: "open", language, app }); });

  it("opens a site on this computer, and leaves a file or an unknown ending to the AI", async () => {
    const { host, run } = mac();
    expect(await quickReplay(asked("abre amazon.com"), INPUT, { host })!.run(signal)).toBe("Listo: abrí amazon.com.");
    expect(run).toHaveBeenCalledWith("/usr/bin/open", ["https://amazon.com/"], signal);
    for (const text of ["abre informe.pdf", "abre javascript.alert", "ve a la tienda", "abre amazon.com y busca zapatos"]) expect(quickReplay(asked(text), INPUT, { host }), text).toBeUndefined();
  });

  it("takes a few words alone only for a minute after an order on the screen", async () => {
    let now = 1_000_000;
    const lent = vi.fn(async () => "Listo");
    const say = (text: string) => quickReplay(asked(text), { ...AWAY, threadId: "short-words" }, { lent: () => lent, clock: { now: () => now, timeZone: () => "UTC" } });
    expect(say("recarga")).toBeUndefined();
    await say("abre amazon.com")!.run(signal);
    for (const [text, command] of [["recarga", { name: "reload" }], ["baja un poco", { direction: "down", pages: "little" }], ["otra vez", { direction: "down", pages: "little" }], ["acércate", { name: "zoom_in" }], ["vuelve atrás", { name: "back" }], ["ve adelante", { name: "forward" }], ["deshaz eso", { name: "undo" }], ["cópialo", { name: "copy" }], ["escribe hola Añá", { kind: "type", text: "hola Añá" }], ["baja", { direction: "down", pages: 1 }], ["otra página", { direction: "down", pages: 1 }]] as const) {
      await say(text)!.run(signal);
      expect(lent.mock.calls.at(-1), text).toMatchObject([command, signal]);
    }
    expect(say("adelante")).toBeUndefined();
    now += 61_000;
    expect(say("recarga")).toBeUndefined();
  });
});

describe("keeping agents to one app", () => {
  it.each([
    ["Mira solo Safari", "es", "safari"], ["oye, por favor solo mira el correo", "es", "el correo"], ["Trabaja solo en Notas", "es", "notas"], ["Pon el modo privado en Chrome", "es", "chrome"],
    ["quiero que uses solo Safari", "es", "safari"], ["Look only at Safari", "en", "safari"], ["turn on private mode for Mail", "en", "mail"],
  ])("%s", (text, language, app) => { expect(quickCommand(text)).toEqual({ kind: "only_app", language, app }); });

  it.each(["Puedes ver todo otra vez", "ya puedes ver todo", "quita el modo privado", "turn off private mode"])("%s ends it", (text) => { expect(quickCommand(text)).toMatchObject({ kind: "all_apps" }); });
  it.each(["quiero ver todo", "¿puedes ver todo?", "no quites el modo privado"])("%s does not", (text) => { expect(quickCommand(text)).toBeUndefined(); });

  it("works at any access level, and without a lent computer says it is not on", async () => {
    const lent = vi.fn(async () => "Listo");
    const ask = (taker?: typeof lent) => quickReplay(asked("mira solo safari", { via: "call" }), { ...AWAY, approvalMode: "ask" }, { lent: () => taker })!.run(signal);
    expect(await ask(lent)).toBe("Listo");
    expect(lent).toHaveBeenCalledWith({ kind: "only_app", language: "es", app: "safari" }, signal);
    await expect(ask()).rejects.toThrow("NOT changed");
  });
});

it.each([["baja un poco la página", "down"], ["oye, sube un poquito la pantalla por favor", "up"], ["scroll a little down", "down"]])("%s moves a little", (text, direction) => {
  expect(quickCommand(text)).toMatchObject({ kind: "scroll", direction, pages: "little" });
});

describe("notes for one app and rehearsing", () => {
  it.each([
    ["Anota para Mail: firma con Saludos, Yuny", "es", "Mail", "firma con Saludos, Yuny"], ["Cuando uses Safari, recuerda abrir pestañas nuevas", "es", "Safari", "abrir pestañas nuevas"],
    ["cuando uses Mail acuérdate de firmar con mi nombre", "es", "Mail", "firmar con mi nombre"], ["Note for Mail: sign as Yuny", "en", "Mail", "sign as Yuny"],
    ["When you use Safari, remember to open new tabs", "en", "Safari", "open new tabs"],
  ])("%s", (text, language, app, note) => { expect(quickCommand(text)).toEqual({ kind: "note_add", language, app, text: note }); });

  it.each([
    ["modo ensayo", true], ["Pon el modo ensayo", true], ["dime qué harías sin tocar nada", true], ["rehearsal mode", true],
    ["termina el ensayo", false], ["quita el modo ensayo", false], ["hazlo de verdad", false], ["end the rehearsal", false],
  ])("%s", (text, on) => { expect(quickCommand(text)).toMatchObject({ kind: "rehearse", on }); });

  it.each([["borra las notas de Mail", "notes_clear"], ["qué notas tienes para las aplicaciones", "notes_list"]])("%s", (text, kind) => { expect(quickCommand(text)).toMatchObject({ kind }); });
  it.each(["prepara el ensayo de mañana", "anota que mañana hay reunión", "cuando uses el coche recuerda la gasolina\ny las llaves", `Anota para Mail: ${"x".repeat(201)}`])("leaves to the AI: %s", (text) => { expect(quickCommand(text)).toBeUndefined(); });

  it("leaves everyday words to the AI when no computer is lent, and never claims a rehearsal that is not on", async () => {
    const ask = (text: string) => quickReplay(asked(text), { ...AWAY, approvalMode: "ask" }, { lent: () => undefined });
    for (const text of ["anota para mañana: comprar pan", "borra las notas de la reunión", "hazlo de verdad"]) expect(ask(text)).toBeUndefined();
    await expect(ask("modo ensayo")!.run(signal)).rejects.toThrow("NOT changed");
  });
});

describe("running one", () => {
  it("takes what the person says in a call, and still nothing another program sent", () => {
    expect(quickReplay(asked("baja la página", { via: "call" }), INPUT, mac())).toBeDefined();
    expect(quickReplay(asked("baja la página", { via: "api" }), INPUT, mac())).toBeUndefined();
    expect(quickReplay(asked("baja la página", { via: "call", peerAsk: true } as unknown as Partial<Message>), INPUT, mac())).toBeUndefined();
  });

  it("is called by its own name, as people do when they talk", () => {
    const heard = (text: string, name = "Pixel") => quickReplay(asked(text, { via: "call" }), INPUT, { ...mac(), name });
    for (const text of ["Pixel, baja la página", "Oye Pixel, baja la página por favor", "pixel baja la página", "Baja la página, Pixel.", "Eh, a ver, baja la página"]) expect(heard(text), text).toBeDefined();
    expect(heard("José baja la página", "Jose")).toBeDefined();
    for (const text of ["Píxeles, baja la página", "Ada, baja la página"]) expect(heard(text), text).toBeUndefined();
  });

  it("tells the time and the date where the server is, at any access level", async () => {
    const say = (text: string) => quickReplay(asked(text), { ...AWAY, approvalMode: "ask" }, { clock, host: mac("win32").host })?.run(signal);
    expect(await say("qué hora es")).toMatch(/^Es la 1:05\s[ap]\.?\s?m\.$/i);
    expect(await say("qué día es hoy")).toContain("15 de diciembre de 2026");
  });

  it("acts on this computer only with Full access, its screen and its tools", () => {
    const refused: [SendTurnInput, NodeJS.Platform][] = [
      [{ ...INPUT, approvalMode: "ask" }, "darwin"], [{ ...INPUT, approvalMode: "auto" }, "darwin"], [AWAY, "darwin"], [INPUT, "freebsd"],
      [{ ...INPUT, integrations: { localComputer: { ...COMPUTER, scope: undefined } } } as SendTurnInput, "darwin"],
    ];
    for (const [input, platform] of refused) expect(quickReplay(asked("sube el volumen"), input, mac(platform))).toBeUndefined();
    for (const platform of ["darwin", "linux", "win32"] as const) expect(quickReplay(asked("sube el volumen"), INPUT, mac(platform))).toBeDefined();
    expect(quickReplay(asked("abre la puerta"), INPUT, mac())).toBeUndefined();
  });

  it("turns the page again only right after turning it, in the same chat", async () => {
    const lent = vi.fn(async () => "Listo.");
    let now = 1_000_000;
    const ask = (text: string, threadId = "again") => quickReplay(asked(text, { via: "call" }), { ...AWAY, threadId }, { lent: () => lent, host: mac().host, clock: { ...clock, now: () => now } });
    expect(ask("otra vez")).toBeUndefined();
    await ask("baja dos páginas")!.run(signal);
    expect(ask("otra vez", "other")).toBeUndefined();
    await ask("otra vez")!.run(signal);
    await ask("un poco más")!.run(signal);
    expect(lent.mock.calls.map(([command]: unknown[]) => command)).toEqual([2, 2, "little"].map((pages) => ({ kind: "scroll", language: "es", direction: "down", pages })));
    now += 61_000;
    expect(ask("otra vez")).toBeUndefined();
    lent.mockRejectedValueOnce(new Error("no window"));
    await expect(ask("sube la página")!.run(signal)).rejects.toThrow();
    expect(ask("más")).toBeUndefined();
  });

  it.each([
    "mueve y ábreme MetaTrader 5", "muévete y ábreme MetaTrader 5", "Mueve y ábreme MetaTrader cinco.", "ábreme el MetaTrader cinco", "quiero que me abras MetaTrader 5",
    "dale, ábreme MetaTrader 5", "ve y ábreme MT5", "hazme el favor de abrir MetaTrader 5", "abre MetaTrader 5 ahora mismo", "¿puedes abrirme MetaTrader 5 ya, por favor?",
  ])("opens what is asked the way people talk: %s", (text) => {
    expect(quickCommand(text)).toEqual({ kind: "open", language: "es", app: "metatrader 5" });
    expect(needsNoAi(text)).toBe(true);
  });

  it.each(["quiero abrir una cuenta de Instagram", "mueve la ventana a la derecha", "necesito que abras un negocio conmigo", "no quiero que abras Safari", "mueve el ratón y abre Safari"])("leaves to the AI: %s", (text) => {
    expect(quickCommand(text)).toBeUndefined();
  });

  it("still gives the AI an order with more to do after opening", () => {
    for (const text of ["mueve y ábreme MetaTrader 5 y enséñame las posiciones", "ábreme MetaTrader 5 busca estrategias"]) expect(needsNoAi(text)).toBe(false);
  });

  it("leaves two requests in one to the AI where the apps cannot be checked first", () => {
    const lent = vi.fn(async () => "Listo.");
    for (const text of ["Abre Word y escribe hola", "open notepad and type hello"]) {
      expect(quickReplay(asked(text), INPUT, mac("win32")), text).toBeUndefined();
      expect(quickReplay(asked(text), AWAY, { lent: () => lent, host: mac().host }), text).toBeUndefined();
    }
    expect(quickReplay(asked("Abre Word"), INPUT, mac("win32"))).toBeDefined();
  });

  it("sends the command to the computer the person lends when the bot lives elsewhere", async () => {
    const lent = vi.fn(async () => "Listo.");
    const { host, run } = mac("linux");
    expect(await quickReplay(asked("abre Safari"), AWAY, { lent: () => lent, host })?.run(signal)).toBe("Listo.");
    expect(lent).toHaveBeenCalledWith({ kind: "open", language: "es", app: "safari" }, signal);
    expect(run).not.toHaveBeenCalled();
    expect(quickReplay(asked("abre Safari"), { ...AWAY, approvalMode: "ask" }, { lent: () => lent, host })).toBeUndefined();
    for (const text of ["abre mt5 busca estrategias aprende a ganar saca ganancias", "Abre MT5, aprende a ganar", "open metatrader 5 learn to trade",
      "abre Mail contesta los correos de hoy", "abre Safari compra zapatos negros", "abre Notas escribe la lista del mercado", "abre Final Cut corta el video de ayer",
      "abre Finder organiza mis descargas", "abre Excel llena la tabla de ventas", "abre el programa que usamos ayer para los videos"]) {
      expect(quickReplay(asked(text), AWAY, { lent: () => lent, host }), text).toBeUndefined();
      expect(needsNoAi(text), text).toBe(false);
    }
    for (const text of ["abre mt5", "abre Visual Studio Code", "abre Final Cut Pro", "abre Microsoft Word", "abre Adobe Photoshop", "abre Image Capture"]) expect(quickReplay(asked(text), AWAY, { lent: () => lent, host }), text).toBeDefined();
    const asksWho = vi.fn(() => lent);
    expect(quickReplay(asked("busca zapatos"), AWAY, { lent: asksWho, host })).toBeUndefined();
    expect(asksWho).not.toHaveBeenCalled();
  });

  it("ignores words that are not the person's own plain message", () => {
    const { host } = mac();
    expect(quickReplay(null, INPUT, { host })).toBeUndefined();
    expect(quickReplay(asked("sube el volumen", { replyToId: "x" }), INPUT, { host })).toBeUndefined();
    expect(quickReplay({ ...asked("sube el volumen"), turnText: "otra cosa\nsube el volumen" }, INPUT, { host })).toBeUndefined();
  });
});
