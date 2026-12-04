import { announcesAction } from "./drivers/chat-announcement.ts";
import { classifyError } from "./drivers/retry.ts";
import { isTaskListTool, openSteps } from "./engine-task-list.ts";

export const KEEP_GOING_NOTE = "Your last reply ended the turn with the work unfinished: it said what you would do next, or that it was not done yet. Continue now with your tools from where you stopped. If one way fails, try another. Stop only when the task is done, or to ask the person for something you cannot get yourself. If the task was in fact already done, send your final answer again as it was.";

export const EMPTY_REPLY_NOTE = "You used tools but ended your turn without any visible answer. If the task is unfinished, continue it now with your tools; then give the person your final answer as plain text.";

export const SERVICE_FAILED_NOTE = "Your last turn was cut off by a temporary failure of the AI service, not by anything you did. Continue the person's request from where it stopped: check what already finished and do not redo it.";

const KEEP_GOING_LIMIT = 3;

function worthRetrying(failure: string): boolean {
  const verdict = classifyError({ text: failure });
  return verdict.transient || verdict.reason === "unknown";
}

const WAITS_FOR_PERSON = /\b(?:env[ií]a(?:me|nos)|m[aá]nda(?:me|nos)|p[aá]sa(?:me|nos)|necesito que|cuando (?:me|t[uú]|lo|la)\b|te espero|inicia(?:r)? sesi[oó]n|d[ií]me|conf[ií]rma|av[ií]same|si quieres|after you|once you|send me|let me know|waiting for you)/i;
const ADMITS_UNFINISHED = /\b(?:(?:todav[ií]a|a[uú]n)\s+no\s+(?:lo\s+|la\s+|los\s+|las\s+)?(?:he|hemos|est[aá]n?)\s+(?:terminad|hech|cread|preparad|list|resuelt|acabad|completad)|(?:todav[ií]a|a[uú]n)\s+falta|sigo\s+(?:buscando|trabajando|revisando|probando|preparando)|(?:haven't|have not)\s+(?:finished|done|made|created|completed)|not (?:done|finished) yet|still need to)/i;
const ANNOUNCES_NEXT_STEP = /^(?:(?:ahora|ya|luego|enseguida|primero)\s*,?\s+)?(?:voy a|vamos a|retomo|contin[uú]o|sigo con|buscar[eé]|revisar[eé]|preparar[eé]|har[eé]|crear[eé]|corregir[eé]|comprobar[eé]|probar[eé]|intentar[eé]|volver[eé] a|editar[eé]|montar[eé]|generar[eé])(?!\p{L})/iu;

function lastSentence(reply: string): string {
  return reply.trim().split(/(?<=[.!…])\s+/u).at(-1)!.replace(/^[*_\s]+/u, "");
}

function waitsForPerson(text: string): boolean {
  return /[?¿]/u.test(text) || WAITS_FOR_PERSON.test(text);
}

export function leftUnfinished(reply: string): boolean {
  const text = reply.trim();
  if (!text || text.length > 4_000 || waitsForPerson(text)) return false;
  return ADMITS_UNFINISHED.test(text) || ANNOUNCES_NEXT_STEP.test(lastSentence(text)) || announcesAction(text);
}

export function stepsLeftNote(steps: readonly string[]): string {
  return `Your checklist still has steps that are not done: ${steps.map((step) => `"${step}"`).join("; ")}. Continue now with your tools and mark each step completed in your task list once it is verified, or remove it if it cannot be done. Stop only when none is left, or to ask the person for something you cannot get yourself.`;
}

/** Sends a conversation on after an unfinished reply or with checklist steps left, at most three times in a row. */
export class KeepGoing {
  #inARow = new Map<string, number>();
  #stepsLeft = new Map<string, string[]>();
  #usedTools = new Set<string>();
  #retried = new Set<string>();

  sawTool(threadId: string, title: string | undefined, input: unknown): void {
    this.#usedTools.add(threadId);
    if (!isTaskListTool(title)) return;
    const steps = openSteps(input);
    if (steps === null) return;
    if (steps.length) this.#stepsLeft.set(threadId, steps);
    else this.#stepsLeft.delete(threadId);
  }

  /** `held` is a turn something else sends on (a goal, or messages the person queued): its state is dropped and nothing is added. */
  /** `failure` is a failed turn's error: one cut off by the service is sent on once in a row. */
  note(threadId: string, reply: string | undefined, held = false, failure?: string): string | undefined {
    if (failure !== undefined && !held) {
      this.#usedTools.delete(threadId);
      if (this.#retried.has(threadId) || !worthRetrying(failure)) {
        this.#retried.delete(threadId);
        return undefined;
      }
      this.#retried.add(threadId);
      return SERVICE_FAILED_NOTE;
    }
    this.#retried.delete(threadId);
    if (held) {
      this.#inARow.delete(threadId);
      this.#usedTools.delete(threadId);
      return undefined;
    }
    const steps = this.#stepsLeft.get(threadId);
    const text = reply?.trim() ?? "";
    const usedTools = this.#usedTools.delete(threadId);
    const note = steps?.length && !(text && waitsForPerson(text)) ? stepsLeftNote(steps) : reply !== undefined && !text && usedTools ? EMPTY_REPLY_NOTE : text && leftUnfinished(text) ? KEEP_GOING_NOTE : undefined;
    const count = this.#inARow.get(threadId) ?? 0;
    if (!note || count >= KEEP_GOING_LIMIT) {
      this.#inARow.delete(threadId);
      if (note) this.#stepsLeft.delete(threadId);
      return undefined;
    }
    this.#inARow.set(threadId, count + 1);
    return note;
  }
}
