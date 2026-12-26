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
    ["baja media página", { kind: "scroll", direction: "down", pages: "half" }],
    ["sube mucho", { kind: "scroll", direction: "up", pages: 3 }],
    ["scroll down a full page", { kind: "scroll", direction: "down", pages: 1 }],
    ["scroll up 12", { kind: "scroll", direction: "up", pages: 2 }],
    ["nueva pestaña", { kind: "shortcut", name: "new_tab" }],
    ["buscar en esta página", { kind: "shortcut", name: "find" }],
    ["pon pantalla completa", { kind: "shortcut", name: "full_screen" }],
    ["minimiza la ventana", { kind: "shortcut", name: "minimize" }],
    ["haz clic aquí", { kind: "pointer", button: "left" }],
    ["doble clic", { kind: "pointer", button: "double" }],
    ["haz clic derecho", { kind: "pointer", button: "right" }],
    ["Presiona comando T", { kind: "keys", modifiers: ["cmd"], key: "t" }],
    ["press cmd+shift+n", { kind: "keys", modifiers: ["cmd", "shift"], key: "n" }],
    ["escribe «Nos vemos a las 5, ¿sí?»", { kind: "type", text: "Nos vemos a las 5, ¿sí?" }],
    ["open github.com/trending", { kind: "open", app: "github.com/trending" }],
    ["abre un correo para ana arroba ejemplo punto com", { kind: "draft", to: "ana@ejemplo.com" }],
    ["open mailto:ana@example.com", { kind: "draft", to: "ana@example.com" }],
  ])("%s", (said, command) => {
    if (command) expect(quickCommand(said)).toMatchObject(command);
    else expect(quickCommand(said)).toBeUndefined();
  });

  it.each([
    "adelante", "vuelve", "atrás", "otra vez", "deshaz eso", "deshazlo", "más", "baja un poco", "recarga", "siguiente",
    "escribe hola", "escribe un resumen aquí", "escribe algo ahí", "escribe el correo en la computadora", "escribe hola y envíalo ahí", "type a reply here",
    "baja la página y dime qué dice", "baja el archivo", "baja 50 páginas", "busca en la página el precio", "recarga la página de ventas cada hora",
    "copia", "guarda", "deshacer", "presiona comando Q", "presiona control mayúscula D", "presiona mayúscula t", "escribe un correo a ana@example.com",
    "abre un correo para Ana", "haz clic en todos los enlaces", "sube la página a producción", "cierra la pestaña y abre Safari",
  ])("leaves to the AI: %s", (said) => expect(["scroll", "shortcut", "type", "keys", "pointer", "draft"]).not.toContain(quickCommand(said)?.kind));
});
