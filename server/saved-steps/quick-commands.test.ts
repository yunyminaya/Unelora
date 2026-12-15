import { describe, expect, it, vi } from "vitest";
import type { SendTurnInput } from "../contracts.ts";
import type { Message } from "../store.ts";
import type { ReplayRequest } from "./dispatch.ts";
import { installedApp, quickCommand, quickReplay, type QuickHost } from "./quick-commands.ts";

const APPS = ["Safari", "Calculator", "System Settings", "Google Chrome", "Notes"];
const COMPUTER = { command: "c", args: [], env: {}, platform: "darwin" as const, scope: "local-computer" as const };
const INPUT: SendTurnInput = { threadId: "t", botId: "b", text: "", approvalMode: "full", integrations: { localComputer: COMPUTER } };
const asked = (text: string, message: Partial<Message> = {}): ReplayRequest =>
  ({ botId: "b", message: { id: "m", at: 1, role: "user", kind: "text", text, ...message }, turnText: text, placePicked: false });

function mac(level = 50, extra: Partial<QuickHost> = {}) {
  let volume = level;
  const run = vi.fn(async (command: string, args: string[]) => {
    const script = args[1] ?? "";
    const set = /^set volume output volume (\d+)/.exec(script);
    if (set) volume = Number(set[1]);
    if (script.startsWith("output volume")) return `${volume}\n`;
    return command.endsWith("pmset") ? "Now drawing from 'AC Power'\n -InternalBattery-0\t83%; charged" : "";
  });
  const host: QuickHost = { platform: "darwin", now: () => Date.UTC(2026, 11, 15, 18, 5), timeZone: () => "America/New_York", apps: () => APPS, run, ...extra };
  return { host, run };
}
const reply = (text: string, host: QuickHost, input = INPUT) => quickReplay(asked(text), input, host)?.run(new AbortController().signal);

describe("what counts as a quick command", () => {
  it.each([
    ["¿Qué hora es?", { kind: "time", language: "es" }],
    ["Oye, sube el volumen por favor", { kind: "volume", language: "es", by: 10 }],
    ["Pon el volumen de la Mac al 40 %", { kind: "volume", language: "es", to: 40 }],
    ["Set the volume to 30%", { kind: "volume", language: "en", to: 30 }],
    ["Silencia la computadora", { kind: "mute", language: "es", on: true }],
    ["Abre Safari en la Mac", { kind: "open", language: "es", app: "safari" }],
    ["¿Cuánta batería tiene la Mac?", { kind: "battery", language: "es" }],
  ])("%s", (text, command) => { expect(quickCommand(text)).toEqual(command); });

  it.each(["¿Qué hora es en Madrid?", "Sube el volumen y abre Safari y busca zapatos en oferta para mañana", "Pon el volumen al 400", "No subas el volumen", "Sube el volumen\nde ventas", "Analiza el volumen de ventas"])(
    "leaves to the AI: %s", (text) => { expect(quickReplay(asked(text), INPUT, mac().host)).toBeUndefined(); });
});

describe("running one", () => {
  it("says the volume the Mac ended at, within its limits", async () => {
    expect(await reply("sube el volumen", mac(95).host)).toBe("Listo: el volumen de la Mac está al 100 %.");
    expect(await reply("turn the volume down", mac(50).host)).toBe("Done: the Mac's volume is at 40%.");
  });

  it("tells the time and the date where the server is", async () => {
    expect(await reply("qué hora es", mac().host)).toMatch(/^Es la 1:05\s[ap]\.?\s?m\.$/i);
    expect(await reply("qué día es hoy", mac().host)).toContain("15 de diciembre de 2026");
  });

  it("opens only an installed app, by its exact name or its Spanish one", async () => {
    const { host, run } = mac();
    expect(await reply("abre la calculadora", host)).toBe("Listo: abrí Calculator.");
    expect(run).toHaveBeenLastCalledWith("/usr/bin/open", ["-a", "Calculator"], expect.anything());
    expect(quickReplay(asked("abre Safari y busca zapatos"), INPUT, host)).toBeUndefined();
    expect(installedApp("chrome", APPS)).toBe("Google Chrome");
  });

  it("rejects when the sound output has no volume, so the AI takes over", async () => {
    await expect(reply("sube el volumen", mac(50, { run: async () => "missing value" }).host)).rejects.toThrow("no volume");
  });

  it("acts on the Mac only with Full access, this computer and its tools; the time needs none", () => {
    const { host } = mac();
    const refused: [SendTurnInput, QuickHost][] = [
      [{ ...INPUT, approvalMode: "ask" }, host], [{ ...INPUT, approvalMode: "auto" }, host], [{ ...INPUT, integrations: {} }, host],
      [{ ...INPUT, integrations: { localComputer: { ...COMPUTER, scope: undefined } } } as SendTurnInput, host], [INPUT, { ...host, platform: "linux" }],
    ];
    for (const [input, on] of refused) expect(quickReplay(asked("sube el volumen"), input, on)).toBeUndefined();
    expect(quickReplay(asked("qué hora es"), { ...INPUT, approvalMode: "ask", integrations: {} }, { ...host, platform: "linux" })).toBeDefined();
  });

  it("ignores words that are not the person's own plain message", () => {
    const { host } = mac();
    expect(quickReplay(null, INPUT, host)).toBeUndefined();
    expect(quickReplay(asked("sube el volumen", { replyToId: "x" }), INPUT, host)).toBeUndefined();
    expect(quickReplay({ ...asked("sube el volumen"), turnText: "otra cosa\nsube el volumen" }, INPUT, host)).toBeUndefined();
  });
});
