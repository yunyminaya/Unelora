// The shortcuts, the browser-only rule and the browser names adapt Freefall's instant commands,
// Copyright (c) 2026 Freefall contributors, MIT License (third_party/freefall/LICENSE).
import { appLabel, isUnelora } from "./app-names.mjs";

const SHORTCUTS = {
  next_tab: { mac: ["ctrl", "tab"], linux: ["ctrl", "tab"], es: "pasé a la siguiente pestaña", en: "moved to the next tab" },
  previous_tab: { mac: ["ctrl", "shift", "tab"], linux: ["ctrl", "shift", "tab"], es: "pasé a la pestaña anterior", en: "moved to the previous tab" },
  zoom_in: { mac: ["cmd", "="], linux: ["ctrl", "shift", "="], es: "acerqué la vista", en: "zoomed in" },
  zoom_out: { mac: ["cmd", "-"], linux: ["ctrl", "-"], es: "alejé la vista", en: "zoomed out" },
  undo: { mac: ["cmd", "z"], linux: ["ctrl", "z"], es: "deshice lo último", en: "undid the last change" },
  find: { browser: true, mac: ["cmd", "f"], linux: ["ctrl", "f"], es: "abrí la búsqueda", en: "opened the find bar" },
  back: { browser: true, mac: ["cmd", "["], linux: ["alt", "left"], es: "volví a la página anterior", en: "went back a page" },
  forward: { browser: true, mac: ["cmd", "]"], linux: ["alt", "right"], es: "avancé una página", en: "went forward a page" },
  reload: { browser: true, mac: ["cmd", "r"], linux: ["ctrl", "r"], es: "recargué la página", en: "reloaded the page" },
  new_tab: { browser: true, mac: ["cmd", "t"], linux: ["ctrl", "t"], es: "abrí una pestaña nueva", en: "opened a new tab" },
  close_tab: { browser: true, mac: ["cmd", "w"], linux: ["ctrl", "w"], es: "cerré la pestaña", en: "closed the tab" },
  reopen_tab: { browser: true, mac: ["cmd", "shift", "t"], linux: ["ctrl", "shift", "t"], es: "volví a abrir la pestaña", en: "reopened the tab" },
  top: { browser: true, mac: ["cmd", "up"], linux: ["ctrl", "home"], es: "fui al principio", en: "went to the top" },
  bottom: { browser: true, mac: ["cmd", "down"], linux: ["ctrl", "end"], es: "fui al final", en: "went to the bottom" },
  copy: { mac: ["cmd", "c"], linux: ["ctrl", "c"], es: "copié lo seleccionado", en: "copied the selection" },
  paste: { mac: ["cmd", "v"], linux: ["ctrl", "v"], es: "pegué lo copiado", en: "pasted" },
  select_all: { mac: ["cmd", "a"], linux: ["ctrl", "a"], es: "seleccioné todo", en: "selected everything" },
  save: { mac: ["cmd", "s"], linux: ["ctrl", "s"], es: "pedí guardar", en: "asked to save" },
  redo: { mac: ["cmd", "shift", "z"], linux: ["ctrl", "shift", "z"], windows: ["ctrl", "y"], es: "rehice lo último", en: "redid the last change" },
  cut: { mac: ["cmd", "x"], linux: ["ctrl", "x"], es: "corté lo seleccionado", en: "cut the selection" },
  full_screen: { mac: ["ctrl", "cmd", "f"], elsewhere: "f11", es: "cambié la pantalla completa", en: "switched full screen" },
  minimize: { mac: ["cmd", "m"], es: "minimicé la ventana", en: "minimized the window" },
  enter: { key: "return", es: "presioné Enter", en: "pressed Enter" },
  escape: { key: "escape", es: "presioné Escape", en: "pressed Escape" },
  tab: { key: "tab", es: "presioné Tabulador", en: "pressed Tab" },
  space: { key: "space", es: "presioné Espacio", en: "pressed Space" },
  arrow_up: { key: "up", es: "presioné la flecha arriba", en: "pressed the up arrow" },
  arrow_down: { key: "down", es: "presioné la flecha abajo", en: "pressed the down arrow" },
  arrow_left: { key: "left", es: "presioné la flecha izquierda", en: "pressed the left arrow" },
  arrow_right: { key: "right", es: "presioné la flecha derecha", en: "pressed the right arrow" },
};
/** Off macOS cua-driver 0.63.3 counts notches, whatever `by` says: the wheel's on Linux, half a window each on Windows. */
const NOTCHES = { linux: { page: 6, half: 3, little: 2 }, win32: { page: 2, half: 1, little: 1 } };
const MAC_LINES = { half: 15, little: 3 };
const MAX_PAGES = 10;
const MAX_TYPED = 200;
const MAX_LABEL = 80;
/** Security: a button that sends, pays, deletes or agrees to something is never pressed on a name alone. */
export const NEEDS_JUDGMENT = /\b(?:envi\w*|manda\w*|send\w*|public\w*|post\w*|tweet\w*|compart\w*|share\w*|paga\w*|pago\w*|pague\w*|pay\w*|compr\w*|buy\w*|purchas\w*|pedido\w*|order\w*|checkout|reserv\w*|book\w*|don\w*|transf\w*|suscri\w*|subscri\w*|borr\w*|elimin\w*|delet\w*|remov\w*|quit\w*|descart\w*|discard\w*|vaci\w*|empty|eras\w*|format\w*|restabl\w*|reset\w*|acept\w*|accept\w*|agree\w*|acuerdo|confirm\w*|autoriz\w*|authori\w*|permit\w*|allow\w*|aprob\w*|approv\w*|instal\w*|install\w*|firm\w*|sign\w*|cerrar sesion|log ?out|ok|si|yes|apagar|shut|reinici\w*|restart\w*)\b/u;
/** Security: where Return sends a message or runs a command, it is not pressed without reading the screen. */
export const RETURN_SENDS = /\b(?:messages|mensajes|whatsapp|telegram|signal|messenger|facetime|slack|discord|teams|skype|wechat|viber|instagram|facebook|gmail|mail|correo|outlook|thunderbird|chat|chatgpt|claude|gemini|terminal|iterm2?|warp|ghostty|kitty|alacritty|konsole|console|powershell|pwsh|cmd|command prompt|simbolo del sistema)\b/u;
const MODIFIERS = ["cmd", "ctrl", "alt", "shift"];
/** Security: these quit an app, sign out or send the open email, so a spoken combination never holds them. */
const keepsOut = ({ modifiers, key }) => key === "q" || (key === "d" && modifiers.includes("shift"));
const BUTTONS = { left: ["click", "hice clic", "clicked"], right: ["right_click", "hice clic derecho", "right-clicked"], double: ["double_click", "hice doble clic", "double-clicked"] };
export const bare = (text) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

const BROWSERS = new Set(["chrome", "msedge", "edge", "arc", "orion", "zen", "zen browser", "duckduckgo", "librewolf", "waterfox", "floorp", "vivaldi", "sigmaos", "dia", "comet", "thorium", "yandex", "epiphany", "gnome web", "konqueror"]);
const BROWSER_FAMILY = /^(?:google chrome|chromium|microsoft edge|mozilla firefox|firefox|safari|brave(?: browser)?|opera)(?: .*)?$/u;

/** Outside a browser these keys mean something else: cmd+R answers an email and runs a program. */
export function isBrowser(app) {
  const name = app.trim().toLowerCase().replace(/-/gu, " ");
  return BROWSERS.has(name) || BROWSER_FAMILY.test(name);
}

const SCREEN_KINDS = new Set(["scroll", "shortcut", "type", "click", "pointer", "keys"]);
export const isScreenCommand = (command) => SCREEN_KINDS.has(command?.kind);

/** The fields of a screen command beyond its kind and language, or null when a value is not acceptable. */
export function screenCommandFields(command) {
  switch (command.kind) {
    case "scroll": {
      const pages = command.pages;
      const size = pages === "little" || pages === "half" || (Number.isInteger(pages) && pages >= 1 && pages <= MAX_PAGES);
      return size && ["up", "down"].includes(command.direction) ? ["direction", "pages"] : null;
    }
    case "shortcut": return typeof command.name === "string" && Object.hasOwn(SHORTCUTS, command.name) ? ["name"] : null;
    case "pointer": return typeof command.button === "string" && Object.hasOwn(BUTTONS, command.button) ? ["button"] : null;
    case "keys": {
      const { modifiers, key } = command;
      const known = Array.isArray(modifiers) && modifiers.length > 0 && new Set(modifiers).size === modifiers.length && modifiers.every((one) => MODIFIERS.includes(one));
      return known && modifiers.some((one) => one !== "shift") && typeof key === "string" && /^[a-z0-9]$/u.test(key) && !keepsOut(command) ? ["modifiers", "key"] : null;
    }
    case "click": return typeof command.name === "string" && bare(command.name) && command.name.length <= MAX_LABEL && !/\p{C}/u.test(command.name) ? ["name"] : null;
    // Security: a control character could press Return and send or run what was typed.
    case "type": return typeof command.text === "string" && command.text.trim() && command.text.length <= MAX_TYPED && !/\p{C}/u.test(command.text) ? ["text"] : null;
    default: return null;
  }
}

/** The answer of a computer-control call, or a rejection when the call did not act. */
export function screenAnswer(result) {
  const structured = result?.structuredContent ?? {};
  const said = result?.content?.find?.((item) => item?.type === "text")?.text;
  const refusal = structured.refusal ?? (structured.effect === "refused" ? structured : null);
  if (result?.isError || refusal) throw new Error(refusal?.message ?? refusal?.code ?? said ?? "the computer refused the action");
  return structured;
}

export async function frontWindow(screen) {
  const { windows } = await screen("list_windows", { on_screen_only: true });
  const front = (Array.isArray(windows) ? windows : [])
    .filter((one) => Number.isSafeInteger(one?.pid) && Number.isSafeInteger(one.window_id) && Number.isSafeInteger(one.z_index) && typeof one.app_name === "string" && !isUnelora(one.app_name))
    .sort((one, other) => other.z_index - one.z_index)[0];
  if (!front) throw new Error("no app window is in front");
  return { app: appLabel(front.app_name), title: typeof front.title === "string" ? front.title : "", at: { pid: front.pid, window_id: front.window_id, delivery_mode: "foreground" } };
}

/** The window itself as a target, so the wheel turns over its middle: paging by key moves nothing while a text field has the focus. */
async function wholeWindow(screen, { pid, window_id }, platform) {
  const { elements } = await screen("get_window_state", { pid, window_id, tree_format: "elements", include_screenshot: false, max_elements: platform === "win32" ? 80 : 1 });
  const area = ({ frame }) => (frame ? frame.w * frame.h : 0);
  const token = [...(elements ?? [])].sort((one, other) => area(other) - area(one))[0]?.element_token;
  if (typeof token !== "string") throw new Error("the window in front cannot be read");
  return { element_token: token };
}

const PRESSABLE = new Set(["AXPress", "AXConfirm", "AXPick", "press", "click", "invoke", "toggle", "select", "jump", "activate", "open"]);
const pressable = ({ actions = [], role = "" }) => actions.some((action) => PRESSABLE.has(action)) || /button|link|tab|menu ?item|check ?box|radio/iu.test(role);

/** The one control the person named. Two that fit, or none, is for the AI, which sees the screen. */
async function namedControl(screen, { pid, window_id }, name) {
  const { elements } = await screen("get_window_state", { pid, window_id, tree_format: "elements", include_screenshot: false });
  const wanted = bare(name);
  const shown = (elements ?? []).filter((one) => typeof one.label === "string" && typeof one.element_token === "string" && one.frame?.w > 0 && one.frame?.h > 0 && pressable(one));
  const exact = shown.filter((one) => bare(one.label) === wanted);
  const found = exact.length > 0 ? exact : shown.filter((one) => bare(one.label).startsWith(`${wanted} `));
  if (found.length === 0) throw new Error(`no button named "${name}" is in the window in front`);
  if (found.length > 1) throw new Error(`${found.length} buttons named "${name}" are in the window in front`);
  const label = found[0].label.trim().slice(0, MAX_LABEL);
  if (NEEDS_JUDGMENT.test(bare(label))) throw new Error(`"${label}" may send, pay, delete or agree to something, so it was not pressed`);
  return { label, token: found[0].element_token };
}

/** The smallest thing under the pointer in the window in front. */
async function underPointer(screen, { pid, window_id }, button) {
  const spot = await screen("get_cursor_position", {});
  if (!Number.isFinite(spot?.x) || !Number.isFinite(spot.y)) throw new Error("the pointer cannot be found");
  const { elements } = await screen("get_window_state", { pid, window_id, tree_format: "elements", include_screenshot: false });
  const holds = ({ frame }) => frame?.w > 0 && frame.h > 0 && spot.x >= frame.x && spot.y >= frame.y && spot.x < frame.x + frame.w && spot.y < frame.y + frame.h;
  const found = (elements ?? []).filter((one) => typeof one.element_token === "string" && holds(one) && (button === "right" || pressable(one)))
    .sort((one, other) => one.frame.w * one.frame.h - other.frame.w * other.frame.h)[0];
  if (!found) throw new Error("nothing to click is under the pointer in the window in front");
  const label = typeof found.label === "string" ? found.label.trim().slice(0, MAX_LABEL) : "";
  if (button !== "right" && (!bare(label) || NEEDS_JUDGMENT.test(bare(label)))) throw new Error(`"${label || "what is under the pointer"}" may send, pay, delete or agree to something, so it was not pressed`);
  return { label, token: found.element_token };
}

/** Carries out one screen command on the window in front and returns the words that answer it.
 * `screen(tool, arguments)` is one computer-control call. */
export async function runScreenCommand(command, screen, platform) {
  const es = command.language === "es";
  const { app, title, at } = await frontWindow(screen);
  switch (command.kind) {
    case "scroll": {
      const part = typeof command.pages === "string" ? command.pages : undefined;
      const little = part === "little";
      const turn = platform === "darwin" ? { by: part ? "line" : "page", amount: part ? MAC_LINES[part] : command.pages } : { by: "line", amount: part ? NOTCHES[platform][part] : NOTCHES[platform].page * command.pages };
      await screen("scroll", { ...at, ...await wholeWindow(screen, at, platform), direction: command.direction, ...turn });
      const down = command.direction === "down";
      return es ? `Listo: ${down ? "bajé" : "subí"}${little ? " un poco" : ""} en ${app}.` : `Done: scrolled ${command.direction}${little ? " a little" : ""} in ${app}.`;
    }
    case "shortcut": {
      const shortcut = SHORTCUTS[command.name];
      if (shortcut.browser && !isBrowser(app)) throw new Error(`${app} is in front, and it is not a browser`);
      if (command.name === "enter" && RETURN_SENDS.test(bare(`${app} ${title}`))) throw new Error(`Enter may send or run something in ${app}, so it was not pressed`);
      const single = shortcut.key ?? (platform === "darwin" ? undefined : shortcut.elsewhere);
      const keys = platform === "darwin" ? shortcut.mac : (platform === "win32" && shortcut.windows) || shortcut.linux;
      if (!single && !keys) throw new Error("this system has no key for that");
      if (single) await screen("press_key", { ...at, key: single });
      else await screen("hotkey", { ...at, keys });
      return es ? `Listo: ${shortcut.es} en ${app}.` : `Done: ${shortcut.en} in ${app}.`;
    }
    case "click": {
      const { label, token } = await namedControl(screen, at, command.name);
      await screen("click", { ...at, element_token: token });
      return es ? `Listo: hice clic en «${label}» en ${app}.` : `Done: I clicked "${label}" in ${app}.`;
    }
    case "pointer": {
      const { label, token } = await underPointer(screen, at, command.button);
      const [tool, hice, did] = BUTTONS[command.button];
      await screen(tool, { ...at, element_token: token });
      return es ? `Listo: ${hice}${label ? ` en «${label}»` : ""} en ${app}.` : `Done: I ${did}${label ? ` "${label}"` : ""} in ${app}.`;
    }
    case "keys": {
      if (RETURN_SENDS.test(bare(`${app} ${title}`))) throw new Error(`those keys may send or run something in ${app}, so they were not pressed`);
      const held = platform === "darwin" ? command.modifiers : [...new Set(command.modifiers.map((one) => (one === "cmd" ? "ctrl" : one)))];
      const keys = [...MODIFIERS.filter((one) => held.includes(one)), command.key];
      await screen("hotkey", { ...at, keys });
      return es ? `Listo: presioné ${keys.join("+")} en ${app}.` : `Done: I pressed ${keys.join("+")} in ${app}.`;
    }
    case "type":
      await screen("type_text", { ...at, text: command.text });
      return es ? `Listo: escribí «${command.text}» en ${app}. No lo envié.` : `Done: I typed "${command.text}" in ${app}. I did not send it.`;
  }
  throw new Error("unknown screen command");
}
