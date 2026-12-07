import type { VoiceLanguage } from "./natural-voice.ts";

const ES_UNITS = ["cero", "uno", "dos", "tres", "cuatro", "cinco", "seis", "siete", "ocho", "nueve", "diez", "once", "doce", "trece", "catorce", "quince", "dieciséis", "diecisiete", "dieciocho", "diecinueve", "veinte", "veintiuno", "veintidós", "veintitrés", "veinticuatro", "veinticinco", "veintiséis", "veintisiete", "veintiocho", "veintinueve"];
const ES_TENS = ["", "", "", "treinta", "cuarenta", "cincuenta", "sesenta", "setenta", "ochenta", "noventa"];
const ES_HUNDREDS = ["", "ciento", "doscientos", "trescientos", "cuatrocientos", "quinientos", "seiscientos", "setecientos", "ochocientos", "novecientos"];
const EN_UNITS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const EN_TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];

function es(n: number): string {
  if (n < 30) return ES_UNITS[n]!;
  if (n < 100) return ES_TENS[Math.floor(n / 10)]! + (n % 10 ? ` y ${ES_UNITS[n % 10]}` : "");
  if (n === 100) return "cien";
  if (n < 1_000) return ES_HUNDREDS[Math.floor(n / 100)]! + (n % 100 ? ` ${es(n % 100)}` : "");
  if (n < 1_000_000) {
    const thousands = Math.floor(n / 1_000);
    const head = thousands === 1 ? "mil" : `${es(thousands).replace(/uno$/, "un")} mil`;
    return head + (n % 1_000 ? ` ${es(n % 1_000)}` : "");
  }
  const millions = Math.floor(n / 1_000_000);
  const head = millions === 1 ? "un millón" : `${es(millions).replace(/uno$/, "un")} millones`;
  return head + (n % 1_000_000 ? ` ${es(n % 1_000_000)}` : "");
}

function en(n: number): string {
  if (n < 20) return EN_UNITS[n]!;
  if (n < 100) return EN_TENS[Math.floor(n / 10)]! + (n % 10 ? `-${EN_UNITS[n % 10]}` : "");
  if (n < 1_000) return `${EN_UNITS[Math.floor(n / 100)]} hundred` + (n % 100 ? ` ${en(n % 100)}` : "");
  if (n < 1_000_000) return `${en(Math.floor(n / 1_000))} thousand` + (n % 1_000 ? ` ${en(n % 1_000)}` : "");
  return `${en(Math.floor(n / 1_000_000))} million` + (n % 1_000_000 ? ` ${en(n % 1_000_000)}` : "");
}

function say(value: number, language: VoiceLanguage): string {
  if (!Number.isFinite(value) || value >= 1e12) return String(value);
  const whole = Math.floor(value);
  const words = language === "es" ? es(whole) : en(whole);
  const fraction = Math.round((value - whole) * 100);
  if (!fraction) return words;
  const decimals = fraction % 10 === 0 ? fraction / 10 : fraction;
  return `${words} ${language === "es" ? "coma" : "point"} ${language === "es" ? es(decimals) : en(decimals)}`;
}

/** "6.200" and "6,200" are six thousand two hundred; "3,5" and "3.5" are three and a half. */
export function parseNumber(raw: string): number | null {
  const digits = raw.replace(/^[.,]+|[.,]+$/g, "");
  const separators = digits.replace(/\d/g, "");
  if (!separators) return Number(digits);
  if (new Set(separators).size === 2) {
    const decimal = digits.lastIndexOf(".") > digits.lastIndexOf(",") ? "." : ",";
    return Number(digits.replace(decimal === "." ? /,/g : /\./g, "").replace(",", "."));
  }
  const groups = digits.split(separators[0]!);
  const thousands = groups.slice(1).every((group) => group.length === 3) && (groups.length > 2 || groups[0]!.length <= 3);
  return thousands ? Number(digits.replace(/[.,]/g, "")) : Number(digits.replace(",", "."));
}

/** Pocket TTS reads digits poorly: times, money, percentages and other numbers become words before they are spoken. */
export function spokenNumbers(text: string, language: VoiceLanguage): string {
  const isEs = language === "es";
  return text
    .replace(/\b([01]?\d|2[0-3]):([0-5]\d)\b/g, (_, h: string, m: string) => {
      const hour = say(Number(h), language);
      const minute = Number(m);
      if (!minute) return hour;
      return isEs ? `${hour} y ${say(minute, language)}` : `${hour} ${minute < 10 ? "oh " : ""}${say(minute, language)}`;
    })
    .replace(/\$\s?(\d[\d.,]*)/g, (whole, raw: string) => {
      const value = parseNumber(raw);
      if (value === null || Number.isNaN(value)) return whole;
      const unit = isEs ? (value === 1 ? "dólar" : "dólares") : (value === 1 ? "dollar" : "dollars");
      return `${say(value, language)} ${unit}`;
    })
    .replace(/(\d[\d.,]*)\s?%/g, (whole, raw: string) => {
      const value = parseNumber(raw);
      return value === null || Number.isNaN(value) ? whole : `${say(value, language)} ${isEs ? "por ciento" : "percent"}`;
    })
    .replace(/(?<![\w])\d[\d.,]*\d|(?<![\w.,])\d(?![\w])/g, (whole) => {
      const value = parseNumber(whole);
      return value === null || Number.isNaN(value) ? whole : say(value, language);
    });
}
