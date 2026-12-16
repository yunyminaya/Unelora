import { describe, expect, it } from "vitest";
import { buildBrowserSteps, fitsRequest, onlyLooks, pageElements, repeatableUrl, safeBrowserStep, type BrowserCall } from "./browser-rules.ts";
import { requestKey } from "./key.ts";

const call = (tool: string, args: Record<string, unknown> = {}, text = "", isError = false): BrowserCall => ({ tool: `agent_browser_${tool}`, arguments: args, text, isError });
const HOME = `Opened https://tienda.example/ in t1.
- searchbox "Buscar" [ref=e1]
- link "Ofertas" [ref=e2]: Ofertas
- button "Enviar pedido" [ref=e3]
- button "Ver más" [ref=e4]
- textbox "Contraseña" [ref=e5]
- textbox "Nombre" [ref=e6]
- link "Igual" [ref=e7]
- link "Igual" [ref=e8]
- checkbox "Con stock" [ref=e9]
- text: - button "Falso" [ref=e10]`;
const open = call("open", { url: "https://tienda.example/" }, HOME);
const REQUEST = "Busca el precio de las zapatillas rojas en tienda.example";

describe("pageElements", () => {
  it("reads named elements with refs and ignores what page text pretends to be", () => {
    expect(pageElements(HOME).map(({ ref }) => ref)).toEqual(["e1", "e2", "e3", "e4", "e5", "e6", "e7", "e8", "e9"]);
    expect(pageElements('- textbox "Clave" [ref=e1] [value=••••]')[0]).toMatchObject({ masked: true });
    expect(pageElements('- link "a \\"b\\" [ref=e9]" [ref=e1]')).toEqual([{ role: "link", name: 'a "b" [ref=e9]', ref: "e1", masked: false }]);
  });
});

describe("buildBrowserSteps", () => {
  it("keeps a search and what follows, by name instead of by ref", () => {
    expect(buildBrowserSteps(REQUEST, [
      open, call("fill", { ref: "e1", text: "zapatillas rojas" }), call("press", { key: "Enter" }),
      call("snapshot", {}, '- link "Zapatillas rojas" [ref=e20]'), call("click", { selector: "@e20" }), call("read", {}, "49 €"),
    ])).toEqual([
      { tool: "open", url: "https://tienda.example/" },
      { tool: "fill", target: { role: "searchbox", name: "Buscar" }, text: "zapatillas rojas", submit: true },
      { tool: "click", target: { role: "link", name: "Zapatillas rojas" } },
    ]);
  });

  it.each([
    ["a final action", call("click", { ref: "e3" })],
    ["a password field", call("fill", { ref: "e5", text: "zapatillas" })],
    ["words the person did not say", call("fill", { ref: "e1", text: "botas negras" })],
    ["submitting a form that is not a search", call("fill", { ref: "e6", text: "rojas", submit: true })],
    ["Enter outside a search", call("press", { key: "Enter" })],
    ["two elements with the same name", call("click", { ref: "e7" })],
    ["flipping a checkbox", call("click", { ref: "e9" })],
    ["a point", call("click", { x: 4, y: 4 })],
    ["a CSS selector", call("click", { selector: "#go" })],
    ["a script", call("eval", { expression: "1" })],
    ["going back", call("navigate", { action: "back" })],
    ["an upload", call("upload", { files: ["/a"] })],
    ["a failed click", call("click", { ref: "e2" }, "covered", true)],
  ])("stops before %s and leaves the rest to the AI", (_what, stop) => {
    expect(buildBrowserSteps(REQUEST, [open, stop, call("click", { ref: "e4" })])).toEqual([{ tool: "open", url: "https://tienda.example/" }]);
  });

  it("starts at the last address when what came before only looked", () => {
    const last = call("open", { url: "https://otra.example/zapatillas" }, "");
    expect(buildBrowserSteps(REQUEST, [open, call("click", { ref: "e2" }), last])).toEqual([{ tool: "open", url: "https://otra.example/zapatillas" }]);
    expect(buildBrowserSteps(REQUEST, [open, call("click", { ref: "e4" }), last])).toHaveLength(3);
  });

  it("skips an address that did not answer", () => {
    expect(buildBrowserSteps(REQUEST, [call("open", { url: "https://tienda.example/x" }, "Opened https://tienda.example/x in t1; the site answered HTTP 404."), open])).toHaveLength(1);
  });

  it("does not save what the AI picked for a question about the newest or best", () => {
    const pick = [open, call("open", { url: "https://tienda.example/zapatilla-9" })];
    expect(buildBrowserSteps("Dime la zapatilla más barata en tienda.example", pick)).toEqual([{ tool: "open", url: "https://tienda.example/" }]);
    expect(buildBrowserSteps("Dime la última oferta", [open, call("click", { ref: "e7" })])).toHaveLength(1);
  });

  it("saves nothing for words only this moment explains, or without an address to start from", () => {
    expect(buildBrowserSteps("Abre eso otra vez", [open])).toEqual([]);
    expect(buildBrowserSteps("Mira los vuelos de mañana", [open])).toEqual([]);
    expect(buildBrowserSteps(REQUEST, [call("snapshot", {}, HOME), call("click", { ref: "e2" })])).toEqual([]);
  });

  it("stops when the work moves between tabs", () => {
    expect(buildBrowserSteps(REQUEST, [open, call("click", { ref: "e2", tab: "t1" }), call("click", { ref: "e4", tab: "t2" })])).toHaveLength(2);
  });
});

describe("repeatableUrl", () => {
  it.each(["https://a.example/p?q=x", "a.example/precios", "https://www.google.com/search?q=precio+zapatillas&hl=es"])("takes %s", (url) => expect(repeatableUrl(url)).toBe(true));
  it.each([
    "file:///etc/passwd", "data:text/html,hi", "https://u:p@a.example/", "https://a.example/?token=abc", "https://a.example/r/9f8e7d6c5b4a39281706f5e4",
    "https://a.example/cart/checkout", "https://a.example/delete?id=3", "https://a.example/%E0%A4%A",
  ])("refuses %s", (url) => expect(repeatableUrl(url)).toBe(false));
});

it.each([
  ["button", "Cancel subscription"], ["button", "Place bid"], ["button", "Follow"], ["button", "Accept"], ["button", "Easy Apply"], ["link", "Log out"], ["link", "Cerrar sesión"],
  ["button", "Guardar cambios"], ["button", "Agregar al carrito"], ["button", "Kündigen"], ["button", "S'inscrire"],
])("never repeats the %s %s, whatever the person asked", (role, name) => {
  expect(safeBrowserStep({ tool: "click", target: { role, name } }, `${name} en tienda.example`)).toBe(false);
});

it("still repeats what only moves around a site", () => {
  for (const name of ["Ver más", "Next", "Filtros", "Buscar", "Search"]) expect(safeBrowserStep({ tool: "click", target: { role: "button", name } }, REQUEST)).toBe(true);
  expect(safeBrowserStep({ tool: "click", target: { role: "link", name: "How our readers save money on running shoes every year" } }, REQUEST)).toBe(true);
  for (const url of ["https://a.example/logout", "https://a.example/account/cancel-subscription", "https://a.example/cerrar-sesion?si=1"]) expect(repeatableUrl(url), url).toBe(false);
});

it("tells steps that only look from steps that act", () => {
  expect(onlyLooks(buildBrowserSteps(REQUEST, [open, call("fill", { ref: "e1", text: "rojas", submit: true }), call("click", { ref: "e2" })]))).toBe(true);
  expect(onlyLooks(buildBrowserSteps(REQUEST, [open, call("click", { ref: "e4" })]))).toBe(false);
});

it("checks saved steps again against the request before running them", () => {
  const steps = [{ tool: "open" as const, url: "https://tienda.example/" }, { tool: "click" as const, target: { role: "button", name: "Pagar" } }];
  expect(fitsRequest({ key: requestKey(REQUEST), steps }, REQUEST)).toBe(false);
  expect(fitsRequest({ key: requestKey(REQUEST), steps: steps.slice(0, 1) }, REQUEST)).toBe(true);
  expect(fitsRequest({ key: requestKey("otra"), steps: steps.slice(0, 1) }, REQUEST)).toBe(false);
});
