import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { headlines, outsideOrder, tellOutside, weatherPlaces } from "./outside.ts";
import { quickCommand } from "./quick-commands.ts";

const signal = new AbortController().signal;
afterEach(() => vi.unstubAllGlobals());

it.each([
  ["¿Qué clima hace en Hialeah?", { kind: "weather", language: "es", place: "hialeah", day: "today" }],
  ["¿Cómo está el tiempo?", { kind: "weather", language: "es", day: "today" }],
  ["¿Va a llover mañana en Miami?", { kind: "weather", language: "es", place: "miami", day: "tomorrow" }],
  ["dime el clima de Nueva York para mañana", { kind: "weather", language: "es", place: "nueva york", day: "tomorrow" }],
  ["¿Va a llover mañana?", { kind: "weather", language: "es", day: "tomorrow" }],
  ["What's the weather in Miami tomorrow?", { kind: "weather", language: "en", place: "miami", day: "tomorrow" }],
  ["Dime las noticias de hoy", { kind: "news", language: "es" }],
  ["read me the news", { kind: "news", language: "en" }],
])("%s", (text, command) => { expect(quickCommand(text)).toEqual(command); });

it.each(["¿Cómo está el tiempo de entrega del pedido?", "noticias de mi tienda", "el clima de la mac", "¿Qué tiempo tengo para terminar?", "escribe las noticias de hoy en un post"])("leaves to the AI: %s", (text) => {
  expect(quickCommand(text)).toBeUndefined();
});

const answer = (body: unknown) => new Response(typeof body === "string" ? body : JSON.stringify(body));
const FORECAST = { current: { temperature_2m: 76.6, weather_code: 3 }, daily: { weather_code: [61, 0], temperature_2m_max: [79.1, 81], temperature_2m_min: [65, 66], precipitation_probability_max: [94, 5] } };

it("tells the weather of a place and remembers it for the next question", async () => {
  const dir = mkdtempSync(join(tmpdir(), "weather-"));
  try {
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      asked.push(url);
      return answer(url.includes("geocoding") ? { results: [{ name: "Hialeah", latitude: 25.86, longitude: -80.28, country_code: "US" }] } : FORECAST);
    });
    const places = weatherPlaces(join(dir, "places.json"));
    expect(await tellOutside({ kind: "weather", language: "es", place: "hialeah", day: "today" }, "b", signal, places))
      .toBe("En Hialeah hay 77 °F y está nublado. Máxima de 79 °F y mínima de 65 °F, con 94 % de probabilidad de lluvia.");
    const later = weatherPlaces(join(dir, "places.json"));
    expect(await tellOutside({ kind: "weather", language: "es", day: "tomorrow" }, "b", signal, later)).toContain("Mañana en Hialeah estará despejado");
    expect(asked).toHaveLength(3);
    expect(later.get("other")).toBeUndefined();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("says nothing when the forecast is broken or the place is unknown", async () => {
  vi.stubGlobal("fetch", async (url: string) => answer(url.includes("geocoding") ? {} : { ...FORECAST }));
  await expect(tellOutside({ kind: "weather", language: "es", place: "xyz", day: "today" }, "b", signal)).rejects.toThrow("no place");
  vi.stubGlobal("fetch", async () => new Response("", { status: 503 }));
  await expect(tellOutside({ kind: "news", language: "es" }, "b", signal)).rejects.toThrow("503");
});

it("reads the headlines of the stories, not the name of the feed", () => {
  const feed = `<rss><channel><title><![CDATA[BBC Mundo]]></title>${["Uno &amp; dos", "<![CDATA[Tres «cuatro»]]>", "5", "6", "7", "8"].map((title) => `<item><guid>x</guid><title>${title}</title></item>`).join("")}</channel></rss>`;
  expect(headlines(feed)).toEqual(["Uno & dos", "Tres «cuatro»", "5", "6", "7"]);
  expect(outsideOrder("noticias")).toEqual({ kind: "news", language: "es" });
});
