import type { PersonalCommand } from "../../electron/quick-commands.mjs";
import { spokenWhen } from "./spoken-when.ts";

type Clock = { now(): number; timeZone(): string };
type Make = (found: RegExpExecArray, clock: Clock) => PersonalCommand | undefined;

/** These orders name the Mac, as "mi calendario" alone may be a connected one or the phone's. */
const MAC_ES = String.raw`(?:de|en)\s+(?:la\s+|mi\s+)?(?:mac|computadora)`;
const MAC_EN = String.raw`(?:on|in|of)\s+(?:the\s+|my\s+)?(?:mac|computer)`;
const CALENDAR_ES = String.raw`(?:el|mi|al)\s+calendario\s+${MAC_ES}`;
const WHEN_ES = String.raw`(hoy|ma[ñn]ana|esta\s+semana)`;
const END = String.raw`\s*[.!?]*\s*$`;
const START = String.raw`^\s*[¿¡]?\s*`;

const when = (said: string | undefined) => (!said || /^(?:hoy|today)$/iu.test(said) ? "today" : /^(?:ma|tomorrow)/iu.test(said) ? "tomorrow" : "week");
const rule = (pattern: string, make: Make): [RegExp, Make] => [new RegExp(START + pattern + END, "iu"), make];

const timed = (kind: "event_add" | "reminder_add", language: "es" | "en"): Make => (found, clock) => {
  const spoken = spokenWhen(found[1]!, clock.now(), clock.timeZone());
  const title = spoken?.rest.replace(/^(?:que|de|to|about)\s+/iu, "");
  if (!spoken || !title) return undefined;
  if (kind === "reminder_add") return { kind, language, title, ...(spoken.at ? { at: spoken.at } : {}) };
  return spoken.at ? { kind, language, title, at: spoken.at } : undefined;
};

const RULES: ReadonlyArray<[RegExp, Make]> = [
  rule(String.raw`(?:dime\s+|lee\s+|l[eé]eme\s+)?(?:qu[eé]\s+(?:tengo|hay))\s+(?:(?:para\s+)?${WHEN_ES}\s+)?en\s+${CALENDAR_ES}(?:\s+(?:para\s+)?${WHEN_ES})?`, (found) => ({ kind: "agenda", language: "es", when: when(found[1] ?? found[2]) })),
  rule(String.raw`(?:lee|l[eé]eme|revisa|dime)\s+${CALENDAR_ES}(?:\s+(?:de|para)\s+${WHEN_ES})?`, (found) => ({ kind: "agenda", language: "es", when: when(found[1]) })),
  rule(String.raw`what\s+do\s+i\s+have\s+(?:(today|tomorrow|this\s+week)\s+)?(?:on|in)\s+(?:the|my)\s+calendar\s+${MAC_EN}(?:\s+(today|tomorrow|this\s+week))?`, (found) => ({ kind: "agenda", language: "en", when: when(found[1] ?? found[2]) })),
  rule(String.raw`(?:agrega|a[ñn]ade|pon|anota|apunta)(?:me)?\s+(?:(?:en|a)\s+)?${CALENDAR_ES}\s*[:,]?\s+(.+?)`, timed("event_add", "es")),
  rule(String.raw`add\s+to\s+(?:the|my)\s+calendar\s+${MAC_EN}\s*[:,]?\s+(.+?)`, timed("event_add", "en")),
  rule(String.raw`(?:dime\s+|lee\s+|l[eé]eme\s+)?(?:qu[eé]\s+recordatorios\s+(?:tengo|hay)|(?:mis|los)\s+recordatorios)\s+${MAC_ES}`, () => ({ kind: "reminders_list", language: "es" })),
  rule(String.raw`(?:what|read\s+(?:me\s+)?(?:the|my))\s+reminders\s+(?:do\s+i\s+have\s+)?${MAC_EN}`, () => ({ kind: "reminders_list", language: "en" })),
  rule(String.raw`(?:recu[eé]rdame\s+${MAC_ES}|(?:crea|agrega|a[ñn]ade|pon|haz)(?:me)?\s+un\s+recordatorio\s+${MAC_ES})\s*[:,]?\s+(.+?)`, timed("reminder_add", "es")),
  rule(String.raw`(?:remind\s+me\s+${MAC_EN}|add\s+a\s+reminder\s+${MAC_EN})\s*[:,]?\s+(.+?)`, timed("reminder_add", "en")),
  rule(String.raw`(?:busca|encuentra|b[uú]scame)\s+(?:a\s+)?(.+?)\s+en\s+(?:los|mis)\s+contactos\s+${MAC_ES}`, (found) => ({ kind: "contact_find", language: "es", name: found[1]! })),
  rule(String.raw`(?:dime\s+)?(?:cu[aá]l\s+es\s+)?el\s+(?:n[uú]mero|tel[eé]fono|correo)\s+de\s+(.+?)\s+en\s+(?:los|mis)\s+contactos\s+${MAC_ES}`, (found) => ({ kind: "contact_find", language: "es", name: found[1]! })),
  rule(String.raw`(?:find|look\s+up)\s+(.+?)\s+in\s+(?:the|my)\s+contacts\s+${MAC_EN}`, (found) => ({ kind: "contact_find", language: "en", name: found[1]! })),
  rule(String.raw`(?:crea|haz|agrega|a[ñn]ade|escribe|guarda)(?:me)?\s+una\s+nota\s+${MAC_ES}\s*(?:[:,]|\s+que\s+diga:?)?\s+(.+?)`, (found) => ({ kind: "mac_note_add", language: "es", text: found[1]! })),
  rule(String.raw`(?:make|add|write|save)\s+a\s+note\s+${MAC_EN}\s*(?:[:,]|\s+that\s+says:?)?\s+(.+?)`, (found) => ({ kind: "mac_note_add", language: "en", text: found[1]! })),
  rule(String.raw`busca(?:me)?\s+en\s+(?:las|mis)\s+notas\s+${MAC_ES}\s*[:,]?\s+(.+?)`, (found) => ({ kind: "mac_notes_find", language: "es", text: found[1]! })),
  rule(String.raw`(?:search|look\s+in)\s+(?:the|my)\s+notes\s+${MAC_EN}\s+for\s+(.+?)`, (found) => ({ kind: "mac_notes_find", language: "en", text: found[1]! })),
];

/** Read from the request itself: a title keeps the person's accents and capitals. */
export function personalOrder(text: string, clock: Clock): PersonalCommand | undefined {
  for (const [pattern, make] of RULES) {
    const found = pattern.exec(text);
    if (found) return make(found, clock);
  }
  return undefined;
}
