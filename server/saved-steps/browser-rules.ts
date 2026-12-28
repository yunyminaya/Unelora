import { z } from "zod";
import { MASKED_VALUE } from "../browser/cdp/snapshot.ts";
import { parseRef } from "../browser/cdp/refs.ts";
import { parseToolCall, type ToolCall } from "../browser/tools.ts";
import { inRequest, requestKey } from "./key.ts";
import { namesFinalAction, namesSecret, namesSiteAction } from "./screen-words.ts";

export const MAX_BROWSER_STEPS = 200;

const target = z.object({ role: z.string().min(1).max(64), name: z.string().min(1).max(1_000) }).strict();
export const browserStepSchema = z.discriminatedUnion("tool", [
  z.object({ tool: z.literal("open"), url: z.string().min(1).max(2_048) }).strict(),
  z.object({ tool: z.literal("scroll"), dx: z.number().finite(), dy: z.number().finite() }).strict(),
  z.object({ tool: z.literal("key"), key: z.string().min(1).max(64) }).strict(),
  z.object({ tool: z.literal("click"), target }).strict(),
  z.object({ tool: z.literal("hover"), target }).strict(),
  z.object({ tool: z.literal("fill"), target, text: z.string().min(1).max(2_000), submit: z.boolean() }).strict(),
  z.object({ tool: z.literal("select"), target, values: z.array(z.string().min(1).max(1_000)).min(1).max(20) }).strict(),
  z.object({ tool: z.literal("check"), target, checked: z.boolean() }).strict(),
]);

export type BrowserStep = z.infer<typeof browserStepSchema>;
export type PageTarget = z.infer<typeof target>;
export interface BrowserRecipe { id: string; key: string; request: string; steps: BrowserStep[]; createdAt: number; lastUsedAt: number }

/** One browser call of the AI's, with the text it answered. */
export interface BrowserCall { tool: string; arguments: Record<string, unknown>; isError: boolean; text: string }

export interface PageElement extends PageTarget { ref: string; masked: boolean }

const ELEMENT_LINE = /^\s*- ([A-Za-z][\w-]*) ("(?:[^"\\]|\\.)*")((?: \[[^\]"]*\])*)/;
const REF_MARK = /\[ref=(e\d+)\]/;

/** The elements a snapshot gave refs to. Page text sits inside JSON quotes or after a colon, so it cannot add one. */
export function pageElements(snapshot: string): PageElement[] {
  return snapshot.split("\n").flatMap((line) => {
    const match = ELEMENT_LINE.exec(line);
    const ref = match && REF_MARK.exec(match[3]!)?.[1];
    if (!match || !ref) return [];
    const name = JSON.parse(match[2]!) as string;
    return name ? [{ role: match[1]!, name, ref, masked: match[3]!.includes(`[value=${MASKED_VALUE}]`) }] : [];
  });
}

export const matchingElements = (elements: readonly PageElement[], wanted: PageTarget): PageElement[] =>
  elements.filter((element) => element.role === wanted.role && element.name === wanted.name);

const tokens = (text: string): string[] =>
  text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const wordSet = (words: string) => new Set(words.split(/\s+/).filter(Boolean));

/** Words that point at something only this moment of the conversation or calendar settles, without accents. */
const ELSEWHERE_WORDS = wordSet(`
  this that it here there these those them previous next yesterday tomorrow tonight another other
  esto esta este estos estas eso esa ese esos esas aquel aquella aquello aqui ahi alli anterior siguiente proximo proxima
  ayer manana otro otra otros otras mismo misma`);
/** Words whose answer the AI picked out of what the page showed that day, without accents. */
const PICKED_WORDS = wordSet(`
  latest newest oldest new last first top best worst cheapest most least lowest highest recent today now current unread
  ultimo ultima ultimos ultimas nuevo nueva nuevos nuevas primero primera primer mejor mejores peor peores mas menos mayor menor
  barato barata baratos baratas caro cara reciente recientes hoy ahora actual actuales`);
const SEARCH_WORDS = wordSet(`
  search find lookup buscar busca busqueda buscador suche suchen rechercher recherche cerca cercare ricerca pesquisar pesquisa
  procurar szukaj wyszukaj поиск искать найти пошук шукати ara arama tim 搜索 搜尋 検索 검색 ค้นหา खोज खोजें`);

const hasWord = (text: string, words: ReadonlySet<string>) => tokens(text).some((token) => words.has(token));
const wordsFromRequest = (text: string, request: string): boolean => {
  const said = new Set(tokens(request));
  const typed = tokens(text);
  return typed.length > 0 && typed.every((token) => said.has(token));
};

const TYPED_ROLES = new Set(["textbox", "searchbox", "combobox", "spinbutton"]);
const FLIPPING_ROLES = new Set(["checkbox", "radio", "switch", "menuitemcheckbox", "menuitemradio"]);
const searchField = ({ role, name }: PageTarget): boolean =>
  role === "searchbox" || (TYPED_ROLES.has(role) && (hasWord(name, SEARCH_WORDS) || /搜索|搜尋|検索|검색|ค้นหา/u.test(name)));

const SECRET_PARAMETER = /token|secret|passw|signature|^sig$|session|^sid$|^auth|^code$|^state$|api_?key|^key$|^otp$|credential/i;
const opaque = (text: string): boolean =>
  text.split(/[^A-Za-z0-9]+/).some((part) => part.length >= 20 && /\d/.test(part) && /[A-Za-z]/.test(part));
const DATED = /(?:19|20)\d{2}(?!\d)/;

function decoded(text: string): string | null {
  try { return decodeURIComponent(text.replace(/\+/g, " ")); } catch { return null; }
}

/** An address that opens the same public page every time: no sign-in details, one-time values or final actions in it. */
export function repeatableUrl(raw: string): boolean {
  if (raw.length > 2_048) return false;
  let url: URL;
  try { url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw) && !/^[\w.-]+:\d/.test(raw) ? raw : `https://${raw}`); } catch { return false; }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) return false;
  if ([...url.searchParams.keys()].some((name) => SECRET_PARAMETER.test(name))) return false;
  const rest = decoded(`${url.pathname} ${url.search} ${url.hash}`);
  const words = rest?.replace(/[^\p{L}\p{N}']+/gu, " ");
  return rest !== null && !opaque(rest) && !namesFinalAction(words) && !namesSiteAction(words);
}

const HARMLESS_KEYS = new Set(["Escape", "Tab", "PageDown", "PageUp", "Home", "End", "ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"]);

/** A long link name is a headline or a product, not an action. */
const committing = ({ role, name }: PageTarget): boolean => (role !== "link" || name.length <= 40) && namesSiteAction(name);

/** Security invariant: a saved browser step never presses a final action, touches a secret field, submits anything but a
 * search, or types words the person did not say. */
export function safeBrowserStep(step: BrowserStep, request: string): boolean {
  switch (step.tool) {
    case "open": return repeatableUrl(step.url) && !(hasWord(request, PICKED_WORDS) && DATED.test(step.url));
    case "scroll": return true;
    case "key": return HARMLESS_KEYS.has(step.key);
    case "hover": return !namesSecret(step.target.name);
    case "click": return !FLIPPING_ROLES.has(step.target.role) && !namesFinalAction(step.target.name) && !namesSecret(step.target.name)
      && !committing(step.target)
      && !(step.target.role === "link" && hasWord(request, PICKED_WORDS) && !wordsFromRequest(step.target.name, request));
    case "fill":
      if (!TYPED_ROLES.has(step.target.role) || namesSecret(step.target.name) || /\p{Cc}/u.test(step.text)) return false;
      return searchField(step.target) ? wordsFromRequest(step.text, request) : !step.submit && inRequest(step.text, request);
    case "select": return !namesSecret(step.target.name) && !namesFinalAction(step.target.name)
      && step.values.every((value) => !namesFinalAction(value) && wordsFromRequest(value, request));
    case "check": return !namesFinalAction(step.target.name) && !namesSecret(step.target.name);
  }
}

/** Steps that only look: opening pages, following links, scrolling and searching. */
export function onlyLooks(steps: readonly BrowserStep[]): boolean {
  return steps.every((step) => step.tool === "open" || step.tool === "scroll" || step.tool === "hover"
    || step.tool === "key" || (step.tool === "click" && step.target.role === "link") || (step.tool === "fill" && searchField(step.target)));
}

export function fitsRequest(recipe: Pick<BrowserRecipe, "key" | "steps">, request: string): boolean {
  return recipe.key === requestKey(request) && repeatableRequest(request) && recipe.steps[0]?.tool === "open"
    && recipe.steps.every((step) => safeBrowserStep(step, request));
}

export const repeatableRequest = (request: string): boolean => requestKey(request) !== "" && !hasWord(request, ELSEWHERE_WORDS);

type Heard = { kind: "step"; step: BrowserStep } | { kind: "nothing" } | { kind: "stop" };
const NOTHING: Heard = { kind: "nothing" };
const STOP: Heard = { kind: "stop" };
const step = (value: BrowserStep): Heard => ({ kind: "step", step: value });

class Pages {
  private elements: PageElement[] = [];
  private focused: PageTarget | null = null;

  saw(text: string): void {
    const seen = pageElements(text);
    if (seen.length) this.elements = seen;
  }

  left(): void {
    this.elements = [];
    this.focused = null;
  }

  named(input: { ref?: string; selector?: string }): PageTarget | null {
    const ref = parseRef(input.ref ?? input.selector ?? "");
    const element = ref ? this.elements.find((candidate) => candidate.ref === ref) : undefined;
    if (!element || element.masked || element.name.endsWith("…") || matchingElements(this.elements, element).length !== 1) return null;
    return { role: element.role, name: element.name };
  }

  focusOn(target: PageTarget | null): void {
    this.focused = target;
  }

  focus(): PageTarget | null {
    return this.focused;
  }
}

function hear(call: ToolCall, pages: Pages): Heard {
  switch (call.name) {
    case "agent_browser_status":
    case "agent_browser_snapshot":
    case "agent_browser_screenshot":
    case "agent_browser_table":
    case "agent_browser_wait": return NOTHING;
    case "agent_browser_read":
    case "agent_browser_open": {
      const url = call.input.url?.trim();
      return url ? step({ tool: "open", url }) : NOTHING;
    }
    case "agent_browser_navigate": return call.input.url !== undefined ? step({ tool: "open", url: call.input.url.trim() })
      : call.input.action === "reload" ? NOTHING : STOP;
    case "agent_browser_tabs": return call.input.action === "list" ? NOTHING
      : call.input.action === "new" && call.input.url ? step({ tool: "open", url: call.input.url.trim() }) : STOP;
    case "agent_browser_scroll": return call.input.ref === undefined && call.input.selector === undefined
      ? step({ tool: "scroll", dx: call.input.dx ?? 0, dy: call.input.dy ?? (call.input.dx === undefined ? 600 : 0) }) : STOP;
    case "agent_browser_click": {
      const named = pages.named(call.input);
      pages.focusOn(named);
      return named && (call.input.button ?? "left") === "left" && (call.input.clickCount ?? 1) === 1 ? step({ tool: "click", target: named }) : STOP;
    }
    case "agent_browser_hover": {
      const named = pages.named(call.input);
      return named ? step({ tool: "hover", target: named }) : STOP;
    }
    case "agent_browser_fill": {
      const named = pages.named(call.input);
      pages.focusOn(named);
      return named && call.input.text ? step({ tool: "fill", target: named, text: call.input.text, submit: call.input.submit === true }) : STOP;
    }
    case "agent_browser_type": {
      const aimed = call.input.ref !== undefined || call.input.selector !== undefined;
      const named = aimed ? pages.named(call.input) : pages.focus();
      pages.focusOn(named);
      return named && call.input.text ? step({ tool: "fill", target: named, text: call.input.text, submit: false }) : STOP;
    }
    case "agent_browser_select": {
      const named = pages.named(call.input);
      return named ? step({ tool: "select", target: named, values: call.input.values }) : STOP;
    }
    case "agent_browser_check": {
      const named = pages.named(call.input);
      return named ? step({ tool: "check", target: named, checked: call.input.checked !== false }) : STOP;
    }
    case "agent_browser_press": return call.input.modifiers?.length ? STOP : step({ tool: "key", key: call.input.key });
    default: return STOP;
  }
}

const HTTP_FAILURE = /; the site answered HTTP \d{3}\.| \(HTTP \d{3}\)\./;

/** Enter right after filling a search field is that search being sent. */
function joinSubmit(heard: Heard[], next: Heard): boolean {
  if (next.kind !== "step" || next.step.tool !== "key" || next.step.key !== "Enter") return false;
  const last = heard.findLast((entry) => entry.kind !== "nothing");
  if (last?.kind !== "step" || last.step.tool !== "fill" || !searchField(last.step.target)) return false;
  last.step.submit = true;
  return true;
}

/** The part of a request's browsing that can run again without the AI. It ends at the first call that can't, and the AI
 * always goes on from there, so a short part is still right. */
export function buildBrowserSteps(request: string, calls: readonly BrowserCall[]): BrowserStep[] {
  if (!repeatableRequest(request)) return [];
  const pages = new Pages();
  const tabs = new Set<string>();
  const heard: Heard[] = [];
  for (const { tool, arguments: args, isError, text } of calls) {
    const parsed = parseToolCall(tool, args);
    if (!parsed.ok) continue;
    const { call } = parsed;
    const tab = (call.input as { tab?: string }).tab;
    if (tab && tab !== "new") tabs.add(tab);
    let next = tabs.size > 1 ? STOP : hear(call, pages);
    const opening = next.kind === "step" && next.step.tool === "open";
    if (isError || (opening && HTTP_FAILURE.test(text))) next = opening || next.kind === "nothing" ? NOTHING : STOP;
    if (next.kind === "step" && next.step.tool === "open") pages.left();
    if (!isError) pages.saw(text);
    if (joinSubmit(heard, next)) continue;
    heard.push(next.kind === "step" && !safeBrowserStep(next.step, request) ? STOP : next);
  }
  const picked = hasWord(request, PICKED_WORDS);
  const steps: BrowserStep[] = [];
  for (const entry of heard) {
    if (entry.kind === "nothing") continue;
    if (entry.kind === "stop" || (picked && entry.step.tool === "open" && steps.length > 0)) break;
    // A new address starts over, unless what came before may have changed something the person asked for.
    if (entry.step.tool === "open" && onlyLooks(steps)) steps.length = 0;
    steps.push(entry.step);
    if (steps.length === MAX_BROWSER_STEPS) break;
  }
  return steps[0]?.tool === "open" ? steps : [];
}

export function browserStepLabel(step: BrowserStep): string {
  switch (step.tool) {
    case "open": return new URL(/^https?:/i.test(step.url) ? step.url : `https://${step.url}`).host;
    case "scroll": return "the page";
    case "key": return step.key;
    default: return JSON.stringify(step.target.name);
  }
}
