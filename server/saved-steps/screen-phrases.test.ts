import { describe, expect, it } from "vitest";
import { quickCommand } from "./quick-commands.ts";

describe("screen commands in ordinary words", () => {
  it.each([
    ["Baja la página", { kind: "scroll", direction: "down", pages: 1 }],
    ["Elora, sube la página un poco por favor", { kind: "scroll", direction: "up", pages: "little" }],
    ["baja dos páginas", { kind: "scroll", direction: "down", pages: 2 }],
    ["Oye, ¿me puedes bajar la página un poco?", { kind: "scroll", direction: "down", pages: "little" }],
    ["ok ahora quiero que subas la página porfa", { kind: "scroll", direction: "up", pages: 1 }],
    ["desliza hacia abajo", { kind: "scroll", direction: "down", pages: 1 }],
    ["scroll down", { kind: "scroll", direction: "down", pages: 1 }],
    ["scroll up three pages", { kind: "scroll", direction: "up", pages: 3 }],
    ["Siguiente pestaña", { kind: "shortcut", name: "next_tab" }],
    ["cambia a la pestaña anterior", { kind: "shortcut", name: "previous_tab" }],
    ["abre una nueva pestaña", { kind: "shortcut", name: "new_tab" }],
    ["open a new tab", { kind: "shortcut", name: "new_tab" }],
    ["Acerca la pantalla", { kind: "shortcut", name: "zoom_in" }],
    ["zoom out", { kind: "shortcut", name: "zoom_out" }],
    ["vuelve a la página anterior", { kind: "shortcut", name: "back" }],
    ["recarga la página", { kind: "shortcut", name: "reload" }],
    ["deshaz lo último en la pantalla", { kind: "shortcut", name: "undo" }],
    ["Escribe Hola, Añá ahí", undefined],
    ["Escribe «Hola, Añá» ahí.", { kind: "type", text: "Hola, Añá" }],
    ["escribe hola en la pantalla", { kind: "type", text: "hola" }],
    ["type hello there", { kind: "type", text: "hello" }],
  ])("%s", (said, command) => {
    if (command) expect(quickCommand(said)).toMatchObject(command);
    else expect(quickCommand(said)).toBeUndefined();
  });

  it.each([
    "adelante", "vuelve", "atrás", "otra vez", "deshaz eso", "deshazlo", "más", "baja un poco", "recarga", "siguiente",
    "escribe hola", "escribe un resumen aquí", "escribe algo ahí", "escribe el correo en la computadora", "escribe hola y envíalo ahí", "type a reply here",
    "baja la página y dime qué dice", "baja el archivo", "baja 50 páginas", "busca en la página el precio", "recarga la página de ventas cada hora",
    "sube la página a producción", "cierra la pestaña y abre Safari",
  ])("leaves to the AI: %s", (said) => expect(["scroll", "shortcut", "type"]).not.toContain(quickCommand(said)?.kind));
});
