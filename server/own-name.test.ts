import { expect, it } from "vitest";
import { withoutOwnName } from "./own-name.ts";
import { isStopCommand } from "./room-holds.ts";

it.each([
  ["Pixel, para", "Pixel", "para"], ["¡Oye, Pixel! para ya", "Pixel", "para ya"], ["Baja la página, Pixel.", "Pixel", "Baja la página"],
  ["jose, anota para Mail: firma José", "José", "anota para Mail: firma José"], ["Ana Sofía abre Safari", "Ana Sofia", "abre Safari"],
  ["abre Pixel", "Pixel", "abre Pixel"], ["Para Pixel", "Pixel", "Para Pixel"], ["Pixel", "Pixel", "Pixel"], ["Pixelado de la foto", "Pixel", "Pixelado de la foto"],
  ["C++ (2), baja", "C++ (2)", "baja"], ["hola", undefined, "hola"],
])("%s", (text, name, left) => { expect(withoutOwnName(text, name)).toBe(left); });

it("stops a bot called by its name, and not on a sentence about it", () => {
  const stops = (text: string) => isStopCommand(withoutOwnName(text, "Pixel"), "Pixel");
  for (const text of ["Pixel, para", "oye Pixel, detente", "para ya, Pixel"]) expect(stops(text), text).toBe(true);
  for (const text of ["para Pixel", "Pixel, para mañana quiero el informe"]) expect(stops(text), text).toBe(false);
});

it.each(["screen-less auto", "Ventas-2", "O'Neil", "R&D", "A/B (beta)", "C++", "a.b*c?", "[x]{y}|z^$", "back\\slash", "#1 & co.", "Ñandú 🦤", "小助手", "~`%@!=<>,;:\""])("takes any name a bot may have: %s", (name) => {
  expect(withoutOwnName(`Oye ${name}, baja la página`, name)).toBe("baja la página");
  expect(withoutOwnName("baja la página", name)).toBe("baja la página");
});
