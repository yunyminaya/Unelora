export interface SpokenWhen { /** The words left once the day and the hour are taken out. */ rest: string; /** Local wall time, "2026-12-31T15:00". */ at?: string }

const WEEKDAYS = ["domingo|sunday", "lunes|monday", "martes|tuesday", "miercoles|wednesday", "jueves|thursday", "viernes|friday", "sabado|saturday"];
const MONTHS = ["enero|january", "febrero|february", "marzo|march", "abril|april", "mayo|may", "junio|june", "julio|july", "agosto|august", "septiembre|setiembre|september", "octubre|october", "noviembre|november", "diciembre|december"];
const HOURS = ["", "una|one", "dos|two", "tres|three", "cuatro|four", "cinco|five", "seis|six", "siete|seven", "ocho|eight", "nueve|nine", "diez|ten", "once|eleven", "doce|twelve"];
const indexOf = (lists: readonly string[], word: string) => lists.findIndex((list) => list.split("|").includes(word));
const any = (lists: readonly string[]) => lists.filter(Boolean).join("|");

const DAY = new RegExp(String.raw`(?:^|[\s\0])(?:(?:para |el |este |el proximo |on |next )*(pasado manana|manana(?! por)|hoy|the day after tomorrow|tomorrow|today|${any(WEEKDAYS)})|(?:para )?el (\d{1,2}) de (${any(MONTHS)})|on (${any(MONTHS)}) (\d{1,2}))(?=[\s\0]|$)`, "u");
const TIME = new RegExp(String.raw`(?:^|\s)(?:(?:para )?a las?|at) (\d{1,2}|${any(HOURS)})(?:(?::| y )(\d{2}|media|cuarto))?(?:\s*(am|pm|a\.m|p\.m|de la manana|de la tarde|de la noche|del mediodia|in the morning|in the afternoon|in the evening))?(?=\s|$)`, "u");

/** One plain character for each character of the request, so a match here names the same place there. */
const folded = (text: string) => Array.from(text.normalize("NFC"), (letter) => {
  const bare = letter.normalize("NFD")[0]!.toLowerCase();
  return /[,;!?¿¡]/u.test(bare) || bare.length !== letter.length ? " ".repeat(letter.length) : bare;
}).join("");

function hourOf(found: RegExpExecArray): [number, number] | null {
  const hour = /^\d/u.test(found[1]!) ? Number(found[1]) : indexOf(HOURS, found[1]!);
  const minute = found[2] === "media" ? 30 : found[2] === "cuarto" ? 15 : Number(found[2] ?? 0);
  if (hour > 23 || minute > 59) return null;
  const part = found[3];
  if (hour === 0 || hour > 12) return [hour, minute];
  if (part === undefined) return [hour < 8 ? hour + 12 : hour, minute];
  const late = /^p|tarde|noche|mediodia|afternoon|evening/u.test(part);
  // "Las doce de la noche" is midnight, and which day it belongs to is a guess.
  if (hour === 12 && /noche|evening/u.test(part)) return null;
  return [late ? (hour % 12) + 12 : hour % 12, minute];
}

/** Takes a day and an hour out of what a person said. Without an hour a day means nine in the morning; an hour with no
 * half of the day is the one people are awake for. Null when the words name a moment that cannot be told. */
export function spokenWhen(text: string, now: number, timeZone: string): SpokenWhen | null {
  const said = text.normalize("NFC");
  let words = folded(said);
  const takeOut = (found: RegExpExecArray | null) => { if (found) words = words.slice(0, found.index) + "\u0000".repeat(found[0].length) + words.slice(found.index + found[0].length); };
  const time = TIME.exec(words);
  takeOut(time);
  const day = DAY.exec(words);
  takeOut(day);
  const rest = Array.from({ length: said.length }, (_, at) => (words[at] === "\u0000" ? " " : said[at])).join("").replace(/\s+/gu, " ").replace(/^[\s,:;.]+|[\s,:;.]+$/gu, "");
  if (!time && !day) return { rest };
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", hourCycle: "h23" }).formatToParts(now).map((part) => [part.type, Number(part.value)]));
  const today = new Date(Date.UTC(parts.year!, parts.month! - 1, parts.day!));
  const clock = time ? hourOf(time) : [9, 0] as const;
  if (!clock) return null;
  const passed = clock[0] * 60 + clock[1] <= parts.hour! * 60 + parts.minute!;
  let ahead = 0;
  if (!day) ahead = passed ? 1 : 0;
  else if (day[1]) {
    const name = day[1];
    const weekday = indexOf(WEEKDAYS, name);
    if (weekday >= 0) ahead = (weekday - today.getUTCDay() + 7) % 7 || (passed ? 7 : 0);
    else ahead = /^(?:pasado|the day)/u.test(name) ? 2 : /^(?:manana|tomorrow)/u.test(name) ? 1 : 0;
  } else {
    const month = indexOf(MONTHS, (day[3] ?? day[4])!), date = Number(day[2] ?? day[5]);
    let wanted = new Date(Date.UTC(parts.year!, month, date));
    if (wanted < today) wanted = new Date(Date.UTC(parts.year! + 1, month, date));
    if (wanted.getUTCMonth() !== month) return null;
    ahead = Math.round((wanted.getTime() - today.getTime()) / 86_400_000);
  }
  if (ahead === 0 && passed) return null;
  const at = new Date(today.getTime() + ahead * 86_400_000 + (clock[0] * 60 + clock[1]) * 60_000);
  return { rest, at: at.toISOString().slice(0, 16) };
}
