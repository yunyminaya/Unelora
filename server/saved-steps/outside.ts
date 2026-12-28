// Weather data by Open-Meteo.com (CC BY 4.0); its free service is for non-commercial use.
// Headlines from the RSS feeds of BBC News, read out with their source.
import { readFileSync } from "node:fs";
import { writeFileAtomic } from "../atomic.ts";

type Language = "es" | "en";
export type OutsideCommand = { kind: "weather"; language: Language; place?: string; day: "today" | "tomorrow" } | { kind: "news"; language: Language };
export const isOutsideCommand = (command: { kind: string }): command is OutsideCommand => command.kind === "weather" || command.kind === "news";

const TIMEOUT_MS = 8_000, HEADLINES = 5, MAX_FEED = 1_000_000;

const IN = String.raw`(?: (?:en|para|de) (.{2,60}?))?`;
const DAY_ES = String.raw`(?: (?:para )?(hoy|manana))?`;
const WEATHER_ES = new RegExp(`^(?:(?:dime )?(?:que|como|cual)(?: es| esta)? (?:el )?(?:clima|tiempo)(?: hace| hay| esta| va a hacer| hara| habra)?|(?:dime |dame )?el (?:clima|pronostico|pronostico del tiempo)|clima|pronostico|(?:va a llover|llovera|hace frio|hace calor))${DAY_ES}${IN}${DAY_ES}$`, "u");
const WEATHER_EN = /^(?:(?:what s|what is|how s|how is|tell me) the weather(?: like)?|weather|will it rain)(?: (today|tomorrow))?(?: in (.{2,60}?))?(?: (today|tomorrow))?$/u;
const NEWS_ES = /^(?:(?:dime|dame|lee|leeme|cuales son|que) )?(?:las )?(?:ultimas )?noticias(?: hay)?(?: de)?(?: hoy)?$/u;
const NEWS_EN = /^(?:(?:tell me|read|read me|give me|what s|what is) )?(?:the )?(?:latest )?(?:news|headlines)(?: today)?$/u;

/** `said` is plain: no accents, capitals or signs. */
export function outsideOrder(said: string): OutsideCommand | undefined {
  const es = WEATHER_ES.exec(said), en = es ? null : WEATHER_EN.exec(said);
  const found = es ?? en;
  if (found) {
    const place = found[2]?.replace(/^(?:hoy|manana|today|tomorrow)$/u, "");
    // "¿Qué tiempo hace que…?" and "el tiempo de entrega" ask how long.
    if (place && (/^(?:que|la mac|mi|el proyecto)\b/u.test(place) || /\btiempo(?: \w+)? (?:de|para) /u.test(said))) return undefined;
    return { kind: "weather", language: es ? "es" : "en", ...(place ? { place } : {}), day: [found[1], found[2], found[3]].some((word) => word === "manana" || word === "tomorrow") ? "tomorrow" : "today" };
  }
  return NEWS_ES.test(said) ? { kind: "news", language: "es" } : NEWS_EN.test(said) ? { kind: "news", language: "en" } : undefined;
}

export interface WeatherPlace { name: string; latitude: number; longitude: number; fahrenheit: boolean }
export interface WeatherPlaces { get(botId: string): WeatherPlace | undefined; set(botId: string, place: WeatherPlace): void }

/** The last place each bot was asked about, so "¿qué clima hace?" needs no place again. */
export function weatherPlaces(file: string): WeatherPlaces {
  let places: Map<string, WeatherPlace> | undefined;
  const all = () => {
    if (places) return places;
    try {
      places = new Map(Object.entries(JSON.parse(readFileSync(file, "utf8")) as Record<string, WeatherPlace>).filter(([, one]) => typeof one?.name === "string" && Number.isFinite(one.latitude) && Number.isFinite(one.longitude)));
    } catch { places = new Map(); }
    return places;
  };
  return {
    get: (botId) => all().get(botId),
    set(botId, place) {
      all().set(botId, place);
      try { writeFileAtomic(file, `${JSON.stringify(Object.fromEntries(all()))}\n`, { mode: 0o600 }); } catch { /* asked again next time */ }
    },
  };
}

/** WMO weather codes, as Open-Meteo reports them. */
const SKY: ReadonlyArray<[number, string, string]> = [
  [0, "despejado", "clear"], [2, "algo nublado", "partly cloudy"], [3, "nublado", "cloudy"], [48, "con niebla", "foggy"], [57, "con llovizna", "with drizzle"],
  [67, "con lluvia", "rainy"], [77, "con nieve", "snowy"], [82, "con aguaceros", "with showers"], [86, "con nieve", "snowy"], [99, "con tormentas", "stormy"],
];
const sky = (code: number, es: boolean) => { const found = SKY.find(([upTo]) => code <= upTo) ?? SKY.at(-1)!; return es ? found[1] : found[2]; };

async function read(url: string, signal: AbortSignal): Promise<string> {
  const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]), redirect: "error" });
  if (!response.ok) throw new Error(`the service answered ${response.status}`);
  const text = await response.text();
  if (text.length > MAX_FEED) throw new Error("the service answered too much");
  return text;
}

async function weather(command: Extract<OutsideCommand, { kind: "weather" }>, botId: string, signal: AbortSignal, places?: WeatherPlaces): Promise<string> {
  const es = command.language === "es";
  let place = places?.get(botId);
  if (command.place) {
    const found = (JSON.parse(await read(`https://geocoding-api.open-meteo.com/v1/search?${new URLSearchParams({ name: command.place, count: "1", language: command.language })}`, signal)) as { results?: { name: string; latitude: number; longitude: number; country_code?: string }[] }).results?.[0];
    if (!found) throw new Error(`no place is named "${command.place}"`);
    place = { name: found.name, latitude: found.latitude, longitude: found.longitude, fahrenheit: found.country_code === "US" };
  }
  if (!place) throw new Error("no place was named");
  const units: Record<string, string> = place.fahrenheit ? { temperature_unit: "fahrenheit" } : {};
  const said = JSON.parse(await read(`https://api.open-meteo.com/v1/forecast?${new URLSearchParams({
    latitude: String(place.latitude), longitude: String(place.longitude), current: "temperature_2m,weather_code",
    daily: "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max", timezone: "auto", forecast_days: "2", ...units,
  })}`, signal)) as { current: { temperature_2m: number; weather_code: number }; daily: { weather_code: number[]; temperature_2m_max: number[]; temperature_2m_min: number[]; precipitation_probability_max: (number | null)[] } };
  if (command.place) places?.set(botId, place);
  const day = command.day === "tomorrow" ? 1 : 0;
  const degrees = (value: number) => { if (!Number.isFinite(value)) throw new Error("the forecast is incomplete"); return `${Math.round(value)} °${place.fahrenheit ? "F" : "C"}`; };
  const high = degrees(said.daily.temperature_2m_max[day]!), low = degrees(said.daily.temperature_2m_min[day]!), rain = said.daily.precipitation_probability_max[day];
  const range = es ? `Máxima de ${high} y mínima de ${low}${rain == null ? "" : `, con ${rain} % de probabilidad de lluvia`}.` : `High of ${high} and low of ${low}${rain == null ? "" : `, with a ${rain}% chance of rain`}.`;
  if (day) return es ? `Mañana en ${place.name} estará ${sky(said.daily.weather_code[1]!, es)}. ${range}` : `Tomorrow in ${place.name} will be ${sky(said.daily.weather_code[1]!, es)}. ${range}`;
  const now = `${degrees(said.current.temperature_2m)}`;
  return es ? `En ${place.name} hay ${now} y está ${sky(said.current.weather_code, es)}. ${range}` : `It is ${now} and ${sky(said.current.weather_code, es)} in ${place.name}. ${range}`;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", "#39": "'" };

export function headlines(feed: string): string[] {
  return [...feed.matchAll(/<item\b[^>]*>[\s\S]*?<title>\s*(?:<!\[CDATA\[([\s\S]*?)\]\]>|([^<]*))\s*<\/title>/gu)]
    .map((found) => (found[1] ?? found[2] ?? "").replace(/&(amp|lt|gt|quot|apos|#39);/gu, (_, name: string) => ENTITIES[name]!).replace(/[\p{Cc}\s]+/gu, " ").trim().slice(0, 200))
    .filter(Boolean).slice(0, HEADLINES);
}

export async function tellOutside(command: OutsideCommand, botId: string, signal: AbortSignal, places?: WeatherPlaces): Promise<string> {
  if (command.kind === "weather") return weather(command, botId, signal, places);
  const es = command.language === "es";
  const titles = headlines(await read(es ? "https://feeds.bbci.co.uk/mundo/rss.xml" : "https://feeds.bbci.co.uk/news/rss.xml", signal));
  if (!titles.length) throw new Error("the news feed had no headlines");
  return `${es ? "Titulares de BBC Mundo" : "Headlines from BBC News"}:\n${titles.map((title, at) => `${at + 1}. ${title}`).join("\n")}`;
}
