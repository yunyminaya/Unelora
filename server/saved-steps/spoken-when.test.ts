import { expect, it } from "vitest";
import { spokenWhen } from "./spoken-when.ts";

/** Wednesday 16 December 2026, 13:05 in Miami. */
const NOW = Date.UTC(2026, 11, 16, 18, 5);
const said = (text: string, now = NOW) => spokenWhen(text, now, "America/New_York");

it.each([
  ["Dentista mañana a las 3 de la tarde", "Dentista", "2026-12-17T15:00"],
  ["cena con Mamá el viernes a las 8 de la noche", "cena con Mamá", "2026-12-18T20:00"],
  ["el 20 de diciembre a las 10:30 reunión", "reunión", "2026-12-20T10:30"],
  ["pagar la luz el 5 de enero", "pagar la luz", "2027-01-05T09:00"],
  ["llamar a Ana a las 4 y media", "llamar a Ana", "2026-12-16T16:30"],
  ["llamar a Ana a las 11", "llamar a Ana", "2026-12-17T11:00"],
  ["Pasado mañana a las nueve, revisión", "revisión", "2026-12-18T09:00"],
  ["call Ana tomorrow at 3 pm", "call Ana", "2026-12-17T15:00"],
  ["el miércoles a las 9 gimnasio", "gimnasio", "2026-12-23T09:00"],
  ["comprar pan para mañana", "comprar pan", "2026-12-17T09:00"],
])("%s", (text, rest, at) => { expect(said(text)).toEqual({ rest, at }); });

it("keeps words that name no moment", () => {
  expect(said("comprar pan y leche")).toEqual({ rest: "comprar pan y leche" });
  expect(said("comprar a las niñas un regalo")).toEqual({ rest: "comprar a las niñas un regalo" });
});

it.each(["reunión hoy a las 10 de la mañana", "fiesta el 31 de febrero", "brindis mañana a las 12 de la noche", "salir a las 27"])("does not guess: %s", (text) => { expect(said(text)).toBeNull(); });

it("counts days in the person's own time zone", () => {
  expect(said("cita mañana a las 9 de la mañana", Date.UTC(2026, 11, 17, 3, 0))?.at).toBe("2026-12-17T09:00");
});
