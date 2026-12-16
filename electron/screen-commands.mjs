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
};
/** Off macOS cua-driver 0.63.3 counts notches, whatever `by` says: the wheel's on Linux, half a window each on Windows. */
const NOTCHES = { linux: { page: 6, little: 2 }, win32: { page: 2, little: 1 } };
const MAX_PAGES = 10;
const MAX_TYPED = 200;

const BROWSERS = new Set(["chrome", "msedge", "edge", "arc", "orion", "zen", "zen browser", "duckduckgo", "librewolf", "waterfox", "floorp", "vivaldi", "sigmaos", "dia", "comet", "thorium", "yandex", "epiphany", "gnome web", "konqueror"]);
const BROWSER_FAMILY = /^(?:google chrome|chromium|microsoft edge|mozilla firefox|firefox|safari|brave(?: browser)?|opera)(?: .*)?$/u;

/** Outside a browser these keys mean something else: cmd+R answers an email and runs a program. */
export function isBrowser(app) {
  const name = app.trim().toLowerCase().replace(/-/gu, " ");
  return BROWSERS.has(name) || BROWSER_FAMILY.test(name);
}

const SCREEN_KINDS = new Set(["scroll", "shortcut", "type"]);
export const isScreenCommand = (command) => SCREEN_KINDS.has(command?.kind);

/** The fields of a screen command beyond its kind and language, or null when a value is not acceptable. */
export function screenCommandFields(command) {
  switch (command.kind) {
    case "scroll": {
      const pages = command.pages;
      const size = pages === "little" || (Number.isInteger(pages) && pages >= 1 && pages <= MAX_PAGES);
      return size && ["up", "down"].includes(command.direction) ? ["direction", "pages"] : null;
    }
    case "shortcut": return typeof command.name === "string" && Object.hasOwn(SHORTCUTS, command.name) ? ["name"] : null;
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

async function frontWindow(screen) {
  const { windows } = await screen("list_windows", { on_screen_only: true });
  const front = (Array.isArray(windows) ? windows : [])
    .filter((one) => Number.isSafeInteger(one?.pid) && Number.isSafeInteger(one.window_id) && Number.isSafeInteger(one.z_index) && typeof one.app_name === "string" && !isUnelora(one.app_name))
    .sort((one, other) => other.z_index - one.z_index)[0];
  if (!front) throw new Error("no app window is in front");
  return { app: appLabel(front.app_name), at: { pid: front.pid, window_id: front.window_id, delivery_mode: "foreground" } };
}

/** The window itself as a target, so the wheel turns over its middle: paging by key moves nothing while a text field has the focus. */
async function wholeWindow(screen, { pid, window_id }, platform) {
  const { elements } = await screen("get_window_state", { pid, window_id, tree_format: "elements", include_screenshot: false, max_elements: platform === "win32" ? 80 : 1 });
  const area = ({ frame }) => (frame ? frame.w * frame.h : 0);
  const token = [...(elements ?? [])].sort((one, other) => area(other) - area(one))[0]?.element_token;
  if (typeof token !== "string") throw new Error("the window in front cannot be read");
  return { element_token: token };
}

/** Carries out one screen command on the window in front and returns the words that answer it.
 * `screen(tool, arguments)` is one computer-control call. */
export async function runScreenCommand(command, screen, platform) {
  const es = command.language === "es";
  const { app, at } = await frontWindow(screen);
  switch (command.kind) {
    case "scroll": {
      const little = command.pages === "little";
      const turn = platform === "darwin" ? { by: little ? "line" : "page", amount: little ? 3 : command.pages } : { by: "line", amount: little ? NOTCHES[platform].little : NOTCHES[platform].page * command.pages };
      await screen("scroll", { ...at, ...await wholeWindow(screen, at, platform), direction: command.direction, ...turn });
      const down = command.direction === "down";
      return es ? `Listo: ${down ? "bajé" : "subí"}${little ? " un poco" : ""} en ${app}.` : `Done: scrolled ${command.direction}${little ? " a little" : ""} in ${app}.`;
    }
    case "shortcut": {
      const shortcut = SHORTCUTS[command.name];
      if (shortcut.browser && !isBrowser(app)) throw new Error(`${app} is in front, and it is not a browser`);
      await screen("hotkey", { ...at, keys: platform === "darwin" ? shortcut.mac : shortcut.linux });
      return es ? `Listo: ${shortcut.es} en ${app}.` : `Done: ${shortcut.en} in ${app}.`;
    }
    case "type":
      await screen("type_text", { ...at, text: command.text });
      return es ? `Listo: escribí «${command.text}» en ${app}. No lo envié.` : `Done: I typed "${command.text}" in ${app}. I did not send it.`;
  }
  throw new Error("unknown screen command");
}
