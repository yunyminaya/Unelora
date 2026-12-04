import { announcesAction } from "./drivers/chat-announcement.ts";

export const KEEP_GOING_NOTE = "Your last reply ended the turn with the work unfinished: it said what you would do next, or that it was not done yet. Continue now with your tools from where you stopped. If one way fails, try another. Stop only when the task is done, or to ask the person for something you cannot get yourself. If the task was in fact already done, send your final answer again as it was.";

const KEEP_GOING_LIMIT = 3;

const WAITS_FOR_PERSON = /\b(?:env[ií]a(?:me|nos)|m[aá]nda(?:me|nos)|p[aá]sa(?:me|nos)|necesito que|cuando (?:me|t[uú]|lo|la)\b|te espero|inicia(?:r)? sesi[oó]n|d[ií]me|conf[ií]rma|av[ií]same|si quieres|after you|once you|send me|let me know|waiting for you)/i;
const ADMITS_UNFINISHED = /\b(?:(?:todav[ií]a|a[uú]n)\s+no\s+(?:lo\s+|la\s+|los\s+|las\s+)?(?:he|hemos|est[aá]n?)\s+(?:terminad|hech|cread|preparad|list|resuelt|acabad|completad)|(?:todav[ií]a|a[uú]n)\s+falta|sigo\s+(?:buscando|trabajando|revisando|probando|preparando)|(?:haven't|have not)\s+(?:finished|done|made|created|completed)|not (?:done|finished) yet|still need to)/i;
const ANNOUNCES_NEXT_STEP = /^(?:(?:ahora|ya|luego|enseguida|primero)\s*,?\s+)?(?:voy a|vamos a|retomo|contin[uú]o|sigo con|buscar[eé]|revisar[eé]|preparar[eé]|har[eé]|crear[eé]|corregir[eé]|comprobar[eé]|probar[eé]|intentar[eé]|volver[eé] a|editar[eé]|montar[eé]|generar[eé])(?!\p{L})/iu;

function lastSentence(reply: string): string {
  return reply.trim().split(/(?<=[.!…])\s+/u).at(-1)!.replace(/^[*_\s]+/u, "");
}

export function leftUnfinished(reply: string): boolean {
  const text = reply.trim();
  if (!text || text.length > 4_000 || /[?¿]/u.test(text) || WAITS_FOR_PERSON.test(text)) return false;
  return ADMITS_UNFINISHED.test(text) || ANNOUNCES_NEXT_STEP.test(lastSentence(text)) || announcesAction(text);
}

/** How many times in a row each conversation was sent on after an unfinished reply. */
export class KeepGoing {
  #inARow = new Map<string, number>();

  note(threadId: string, reply: string | undefined): string | undefined {
    const count = this.#inARow.get(threadId) ?? 0;
    if (!reply || !leftUnfinished(reply) || count >= KEEP_GOING_LIMIT) {
      if (!reply || !leftUnfinished(reply)) this.#inARow.delete(threadId);
      return undefined;
    }
    this.#inARow.set(threadId, count + 1);
    return KEEP_GOING_NOTE;
  }
}
