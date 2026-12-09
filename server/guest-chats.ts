// A chat app's contacts answered by a bot (server/whatsapp-links.ts, server/telegram-links.ts).
// Security: whoever writes is a stranger, so every turn goes through the fenced, confined door a phone line uses
// (server/bot-api-host.ts `outside`): nothing a contact writes acts as the owner.
import type { BotApiReply } from "../shared/bot-api.ts";

const READ_EVERY_MS = 2_500;
const GIVE_UP_MS = 60 * 60_000;
const HOUR_MS = 60 * 60_000;
const KEYS_MAX = 2_000;
export const THREADS_MAX = 500;
/** A contact who wrote nothing for this long starts a new conversation. */
export const FRESH_AFTER_MS = 24 * 60 * 60_000;
/** Each contact may start this many turns an hour: every turn is paid for. */
export const PER_CONTACT_HOUR = 30;

/** A stranger's fenced turn (server/bot-api-host.ts `outside`). */
export interface GuestBot {
  ask(botId: string, message: string, thread?: string): Promise<{ status: number; body: BotApiReply | { error: string } }>;
  read(botId: string, thread: string): BotApiReply | null;
}

const PHRASES = {
  en: { checking: "Let me check that and I'll get back to you shortly.", failed: "Sorry, I can't answer right now. We'll get back to you soon." },
  es: { checking: "Déjame consultarlo y te respondo en breve.", failed: "Disculpa, ahora no puedo responder. Te escribiremos pronto." },
  pt: { checking: "Vou verificar e já te respondo.", failed: "Desculpe, não consigo responder agora. Vamos te escrever em breve." },
};
type Phrases = (typeof PHRASES)["en"];
export const guestPhrases = (language: string): Phrases => (language.startsWith("es") ? PHRASES.es : language.startsWith("pt") ? PHRASES.pt : PHRASES.en);

/** Where one contact's replies go. `live` turns false once the link that heard them is gone. */
export interface GuestReplyTo {
  send(text: string): Promise<void>;
  typing(): void;
  live(): boolean;
  language: string;
}

export interface GuestChatsOptions {
  guest: GuestBot;
  /** The saved contact → thread pairs; `saved()` is called after a change. */
  threads: Map<string, string>;
  saved(): void;
  now: () => number;
  log: (line: string) => void;
  readEveryMs?: number;
}

export class GuestChats {
  readonly #o: GuestChatsOptions;
  readonly #queues = new Map<string, Promise<void>>();
  readonly #lastAt = new Map<string, number>();
  readonly #turns = new Map<string, number[]>();

  constructor(options: GuestChatsOptions) {
    this.#o = options;
  }

  /** One contact's line; `key` is the bot and the contact, as `${botId}|${contact}`. */
  take(botId: string, key: string, text: string, to: GuestReplyTo): void {
    if (!text.trim() || !this.#withinLimit(key)) return;
    const run = (this.#queues.get(key) ?? Promise.resolve()).then(() => this.#answer(botId, key, text.trim(), to))
      .catch((error: unknown) => this.#o.log(`guest chat: ${error instanceof Error ? error.message : String(error)}`));
    this.#queues.set(key, run);
    void run.finally(() => { if (this.#queues.get(key) === run) this.#queues.delete(key); });
  }

  forget(prefix: string): void {
    for (const key of this.#o.threads.keys()) if (key.startsWith(prefix)) this.#o.threads.delete(key);
  }

  #withinLimit(key: string): boolean {
    const since = this.#o.now() - HOUR_MS;
    const times = (this.#turns.get(key) ?? []).filter((at) => at > since);
    const ok = times.length < PER_CONTACT_HOUR;
    if (ok) times.push(this.#o.now());
    this.#turns.set(key, times);
    if (this.#turns.size > KEYS_MAX) this.#turns.delete(this.#turns.keys().next().value!);
    if (!ok) this.#o.log("guest chat: a contact wrote too many messages this hour");
    return ok;
  }

  #remember(key: string, thread: string): void {
    const threads = this.#o.threads;
    threads.delete(key);
    threads.set(key, thread);
    while (threads.size > THREADS_MAX) threads.delete(threads.keys().next().value!);
    this.#o.saved();
  }

  async #answer(botId: string, key: string, text: string, to: GuestReplyTo): Promise<void> {
    const say = guestPhrases(to.language);
    const last = this.#lastAt.get(key);
    this.#lastAt.set(key, this.#o.now());
    if (this.#lastAt.size > KEYS_MAX) this.#lastAt.delete(this.#lastAt.keys().next().value!);
    let thread = last !== undefined && this.#o.now() - last > FRESH_AFTER_MS ? undefined : this.#o.threads.get(key);
    to.typing();
    let answer = await this.#o.guest.ask(botId, text, thread);
    if (answer.status === 404 && thread) {
      thread = undefined;
      answer = await this.#o.guest.ask(botId, text);
    }
    const body = answer.body;
    if ("error" in body) { await to.send(say.failed); return; }
    if (body.thread !== this.#o.threads.get(key)) this.#remember(key, body.thread);
    if ("reply" in body) { if (body.reply.trim()) await to.send(body.reply); return; }
    let toldChecking = false;
    const checking = async () => { if (!toldChecking) { toldChecking = true; await to.send(say.checking); } };
    if (body.status === "needs_approval") await checking();
    const until = this.#o.now() + GIVE_UP_MS;
    while (to.live() && this.#o.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, this.#o.readEveryMs ?? READ_EVERY_MS));
      const state = this.#o.guest.read(botId, body.thread);
      if (!state) return;
      if ("reply" in state) { if (state.reply.trim()) await to.send(state.reply); return; }
      if (state.status === "needs_approval") await checking();
      else to.typing();
    }
  }
}
