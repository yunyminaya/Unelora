import { blankCode } from "../shared/skill-command.ts";
import { announcesAction } from "./drivers/chat-announcement.ts";
import { isTaskListTool, openSteps } from "./engine-task-list.ts";

export const KEEP_GOING_NOTE = "Your last reply ended the turn with the work unfinished: it said what you would do next, or that it was not done yet. Continue now with your tools from where you stopped. If one way fails, try another. Stop only when the task is done, or to ask the person for something you cannot get yourself. If the task was in fact already done, send your final answer again as it was.";

export const EMPTY_REPLY_NOTE = "You used tools but ended your turn without any visible answer. If the task is unfinished, continue it now with your tools; then give the person your final answer as plain text.";

export const STEP_CAP_NOTE = "Your previous turn stopped at the step limit; continue from where it stopped.";

/** Sends in a row in which the bot used no tool: it is stuck, not working. */
const KEEP_GOING_STALLED = 3;
/** Sends in a row however much it works, so a task that never settles stops costing. */
export const KEEP_GOING_MAX = 25;
export const VERIFY_NOTE = "Before you hand this over, check the result against what they asked: open, run or test what you made with your tools, skills and MCP servers. Fix anything that falls short and carry on. When it all holds, give your final answer with the result and one line on how you checked it; if you already checked it, send your final answer again as it was.";
/** Tool calls in one request before its finished answer is checked once: below that, checking costs more than it finds. */
export const VERIFY_AFTER_TOOLS = 3;
/** Steps that act outside the bot's computer or hand work on: a check could repeat them, so they never count. */
const ACTS_OUTSIDE = /composio|coordinate_bots|phone|send|mail|message|post|publish|pay|buy|order|book|delete|share|invite|call/i;

const WAITS_FOR_PERSON = /\b(?:env[ií]a(?:me|nos)|m[aá]nda(?:me|nos)|p[aá]sa(?:me|nos)|necesito que|cuando (?:me|t[uú]|lo|la)\b|te espero|inicia(?:r)? sesi[oó]n|d[ií]me|conf[ií]rma|av[ií]same|si quieres|after you|once you|send me|let me know|waiting for you)/i;
const ADMITS_UNFINISHED = /\b(?:(?:todav[ií]a|a[uú]n)\s+no\s+(?:lo\s+|la\s+|los\s+|las\s+)?(?:he|hemos|est[aá]n?)\s+(?:terminad|hech|cread|preparad|list|resuelt|acabad|completad)|(?:todav[ií]a|a[uú]n)\s+falta|sigo\s+(?:buscando|trabajando|revisando|probando|preparando)|(?:haven't|have not)\s+(?:finished|done|made|created|completed)|not (?:done|finished) yet|still need to)/i;
const ANNOUNCES_NEXT_STEP = /^(?:(?:ahora|ya|luego|enseguida|primero)\s*,?\s+)?(?:voy a|vamos a|retomo|contin[uú]o|sigo con|buscar[eé]|revisar[eé]|preparar[eé]|har[eé]|crear[eé]|corregir[eé]|comprobar[eé]|probar[eé]|intentar[eé]|volver[eé] a|editar[eé]|montar[eé]|generar[eé])(?!\p{L})/iu;

function lastSentence(reply: string): string {
  return reply.trim().split(/(?<=[.!…])\s+/u).at(-1)!.replace(/^[*_\s]+/u, "");
}

function replyProse(reply: string): string {
  return blankCode(reply)
    .replace(/^\s*>.*$/gmu, " ")
    .replace(/“[^”]*”|«[^»]*»|"[^"]*"/gu, " texto ")
    .replace(/(\b(?:dice|pregunta|muestra)\s*:?\s*)¿[^?\n]*\?/giu, "$1texto.")
    .trim();
}

function waitsForPerson(text: string): boolean {
  return /[?¿]/u.test(text) || WAITS_FOR_PERSON.test(text);
}

export function leftUnfinished(reply: string): boolean {
  if (reply.length > 4_000) return false;
  const text = replyProse(reply);
  if (!text || waitsForPerson(text)) return false;
  return ADMITS_UNFINISHED.test(text) || ANNOUNCES_NEXT_STEP.test(lastSentence(text)) || announcesAction(text);
}

export function stepsLeftNote(steps: readonly string[]): string {
  return `Your checklist still has steps that are not done: ${steps.map((step) => `"${step}"`).join("; ")}. Continue now with your tools and mark each step completed in your task list once it is verified, or remove it if it cannot be done. Stop only when none is left, or to ask the person for something you cannot get yourself.`;
}

/** Sends a conversation on after an unfinished reply or with checklist steps left: as long as it keeps working, up to
 * KEEP_GOING_MAX times in a row, and at most three times in a row when it used no tool. */
export class KeepGoing {
  readonly #checkWork: boolean;

  /** checkWork: a person's request that took real work is checked once before it is handed over. */
  constructor({ checkWork = false }: { checkWork?: boolean } = {}) {
    this.#checkWork = checkWork;
  }

  #inARow = new Map<string, number>();
  #stalled = new Map<string, number>();
  #stepsLeft = new Map<string, string[]>();
  #usedTools = new Set<string>();
  #requestTools = new Map<string, number>();
  #checked = new Set<string>();

  sawTool(threadId: string, title: string | undefined, input: unknown): void {
    this.#usedTools.add(threadId);
    if (this.#requestTools.has(threadId) && !ACTS_OUTSIDE.test(title ?? "")) this.#requestTools.set(threadId, this.#requestTools.get(threadId)! + 1);
    if (!isTaskListTool(title)) return;
    const steps = openSteps(input);
    if (steps === null) return;
    if (steps.length) this.#stepsLeft.set(threadId, steps);
    else this.#stepsLeft.delete(threadId);
  }

  reset(threadId: string): void {
    this.#inARow.delete(threadId);
    this.#stalled.delete(threadId);
    this.#stepsLeft.delete(threadId);
    this.#usedTools.delete(threadId);
  }

  /** A new request from the person: its work is checked once before it is handed over. Work another bot or an
   * automation asked for is never checked here. */
  newRequest(threadId: string): void {
    this.reset(threadId);
    this.#requestTools.set(threadId, 0);
    this.#checked.delete(threadId);
  }

  forget(threadId: string): void {
    this.reset(threadId);
    this.#requestTools.delete(threadId);
    this.#checked.delete(threadId);
  }

  #checkFirst(threadId: string, text: string, awaitingPerson: boolean): string | undefined {
    if (!this.#checkWork || !text || awaitingPerson || this.#checked.has(threadId) || (this.#requestTools.get(threadId) ?? 0) < VERIFY_AFTER_TOOLS) return undefined;
    this.#checked.add(threadId);
    return VERIFY_NOTE;
  }

  note(threadId: string, reply: string | undefined, held = false): string | undefined {
    if (held || reply === undefined) {
      this.reset(threadId);
      return undefined;
    }
    const steps = this.#stepsLeft.get(threadId);
    const text = reply.trim();
    const usedTools = this.#usedTools.delete(threadId);
    const awaitingPerson = waitsForPerson(replyProse(text));
    const note = steps?.length && !awaitingPerson ? stepsLeftNote(steps)
      : !text && usedTools ? EMPTY_REPLY_NOTE
      : leftUnfinished(text) ? KEEP_GOING_NOTE : this.#checkFirst(threadId, text, awaitingPerson);
    const count = this.#inARow.get(threadId) ?? 0;
    const stalled = usedTools ? 0 : (this.#stalled.get(threadId) ?? 0) + 1;
    if (!note || count >= KEEP_GOING_MAX || stalled > KEEP_GOING_STALLED) {
      this.reset(threadId);
      return undefined;
    }
    this.#inARow.set(threadId, count + 1);
    this.#stalled.set(threadId, stalled);
    return note;
  }
}
