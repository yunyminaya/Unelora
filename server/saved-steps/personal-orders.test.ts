import { describe, expect, it, vi } from "vitest";
import type { CommandHost } from "../../electron/quick-commands.mjs";
import type { SendTurnInput } from "../contracts.ts";
import type { Message } from "../store.ts";
import { quickCommand, quickReplay } from "./quick-commands.ts";

const clock = { now: () => Date.UTC(2026, 11, 16, 18, 5), timeZone: () => "America/New_York" };
const order = (text: string) => quickCommand(text, clock);

describe("the person's own apps on the Mac", () => {
  it.each([
    ["¿Qué tengo hoy en el calendario de la Mac?", { kind: "agenda", language: "es", when: "today" }],
    ["qué tengo en mi calendario de la Mac mañana", { kind: "agenda", language: "es", when: "tomorrow" }],
    ["Oye, léeme el calendario de la computadora para esta semana", { kind: "agenda", language: "es", when: "week" }],
    ["Agrega al calendario de la Mac: Dentista mañana a las 3", { kind: "event_add", language: "es", title: "Dentista", at: "2026-12-17T15:00" }],
    ["¿Qué recordatorios tengo en la Mac?", { kind: "reminders_list", language: "es" }],
    ["Recuérdame en la Mac comprar Pan", { kind: "reminder_add", language: "es", title: "comprar Pan" }],
    ["recuérdame en la mac que llame a José el viernes a las 10", { kind: "reminder_add", language: "es", title: "llame a José", at: "2026-12-18T10:00" }],
    ["Busca a José Pérez en los contactos de la Mac", { kind: "contact_find", language: "es", name: "José Pérez" }],
    ["¿Cuál es el teléfono de Ana en mis contactos de la Mac?", { kind: "contact_find", language: "es", name: "Ana" }],
    ["Haz una nota en la Mac que diga: ideas para el Café", { kind: "mac_note_add", language: "es", text: "ideas para el Café" }],
    ["Busca en las notas de la Mac receta", { kind: "mac_notes_find", language: "es", text: "receta" }],
    ["What do I have tomorrow on my calendar on the Mac?", { kind: "agenda", language: "en", when: "tomorrow" }],
  ])("%s", (text, command) => { expect(order(text)).toEqual(command); });

  it.each(["¿Qué tengo hoy en mi calendario?", "Recuérdame comprar pan", "haz una nota de lo que hablamos", "Agrega al calendario de la Mac: Dentista", "busca a Ana en internet"])("leaves to the AI or the phone: %s", (text) => {
    expect(order(text)).toBeUndefined();
  });
});

describe("what opens with the computer, and how long each app is used", () => {
  it.each([
    ["Abre Safari al encender la Mac", { kind: "startup_add", language: "es", app: "safari" }],
    ["Quiero que Spotify se abra cuando prenda la computadora", { kind: "startup_add", language: "es", app: "spotify" }],
    ["No abras Spotify al encender la computadora", { kind: "startup_remove", language: "es", app: "spotify" }],
    ["Haz que Spotify no se abra al encender la Mac", { kind: "startup_remove", language: "es", app: "spotify" }],
    ["¿Qué aplicaciones se abren al encender la Mac?", { kind: "startup_list", language: "es" }],
    ["open Safari when the Mac starts", { kind: "startup_add", language: "en", app: "safari" }],
    ["Empieza a contar las aplicaciones", { kind: "usage_count", language: "es", on: true }],
    ["deja de contar cuánto uso cada app", { kind: "usage_count", language: "es", on: false }],
    ["¿Cuánto he usado cada aplicación hoy?", { kind: "usage", language: "es", when: "today" }],
    ["¿Qué aplicaciones he usado más esta semana?", { kind: "usage", language: "es", when: "week" }],
    ["borra el uso de las aplicaciones", { kind: "usage_clear", language: "es" }],
    ["Abre Safari", { kind: "open", language: "es", app: "safari" }],
  ])("%s", (text, command) => { expect(order(text)).toEqual(command); });
});

const asked = (text: string) => ({ botId: "b", message: { id: "m", at: 1, role: "user", kind: "text", text } as Message, turnText: text, placePicked: false });
const INPUT: SendTurnInput = { threadId: "t", botId: "b", text: "", approvalMode: "full", integrations: {} };

it("opens the person's apps only with Full access, and the weather with any", async () => {
  const lent = vi.fn(async () => "hecho");
  const deps = { clock, lent: () => lent, host: {} as CommandHost, places: { get: () => undefined, set() {} } };
  const agenda = asked("¿Qué tengo hoy en el calendario de la Mac?");
  expect(quickReplay(agenda, { ...INPUT, approvalMode: "ask" }, deps)).toBeUndefined();
  expect(await quickReplay(agenda, INPUT, deps)!.run(new AbortController().signal)).toBe("hecho");
  expect(quickReplay(asked("¿Qué clima hace en Miami?"), { ...INPUT, approvalMode: "ask" }, deps)).toBeDefined();
  expect(quickReplay(asked("¿Qué clima hace?"), INPUT, deps)).toBeUndefined();
});
