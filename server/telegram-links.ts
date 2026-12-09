// Telegram: a person gives one bot the token of a Telegram bot they made with @BotFather, and the bot then answers the
// people who write to that Telegram bot in a private chat. Groups and channels are never read or answered.
// Updates are fetched by long polling (getUpdates), so nothing on this server is reachable from Telegram.
// Security: the token is kept in this file alone (mode 600), never listed, logged or sent anywhere but Telegram's Bot API;
// a request's URL holds it, so no URL is ever logged. Whoever writes is a stranger: every turn is fenced and confined
// (server/guest-chats.ts).
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";

import { writeFileAtomic } from "./atomic.ts";
import { DATA_DIR } from "./config.ts";
import { GuestChats, type GuestBot } from "./guest-chats.ts";
import { parseJson } from "./schema.ts";

const API = "https://api.telegram.org";
const TOKEN = /^\d{5,16}:[\w-]{30,60}$/;
const POLL_SECONDS = 50;
const PART_MAX = 3_500;
const PARTS_MAX = 10;
const RETRY_MS = [2_000, 5_000, 15_000, 60_000, 5 * 60_000];
/** A message older than this when it arrives waited out a long outage; answering it now would surprise its writer. */
const STALE_MS = 6 * 60 * 60_000;

const linkSchema = z.object({
  botId: z.string().regex(/^[\w-]{1,128}$/),
  token: z.string().regex(TOKEN),
  username: z.string().max(64),
  language: z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/),
});
const fileSchema = z.object({
  version: z.literal(1),
  links: z.array(linkSchema),
  threads: z.array(z.tuple([z.string(), z.string()])),
});
type Link = z.output<typeof linkSchema>;

export type TelegramStatus = "off" | "linked" | "refused";
/** What the app may see: never the token. */
export interface TelegramView { status: TelegramStatus; username: string | null }

export class TelegramLinkError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

interface TelegramMessage {
  message_id: number;
  date: number;
  text?: string;
  chat: { id: number; type: string };
  from?: { is_bot?: boolean };
}
interface Update { update_id: number; message?: TelegramMessage }

export interface TelegramLinksOptions {
  guest: GuestBot;
  botName(botId: string): string | null;
  dir?: string;
  fetch?: typeof fetch;
  now?: () => number;
  log?: (line: string) => void;
  readEveryMs?: number;
  /** Seconds a getUpdates call waits for news; tests use 0. */
  pollSeconds?: number;
}

interface Live {
  link: Link;
  stop: AbortController;
  refused: boolean;
}

/** A reply in Telegram-sized parts. */
export function telegramParts(reply: string): string[] {
  const parts: string[] = [];
  let rest = reply.trim();
  while (rest.length > 0 && parts.length < PARTS_MAX) {
    let cut = rest.length <= PART_MAX ? rest.length : rest.lastIndexOf("\n", PART_MAX);
    if (cut < PART_MAX / 2) cut = PART_MAX;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  return parts.filter(Boolean);
}

/** `/start` (with or without a deep-link payload) opens a chat; the bot sees a greeting, not a command. */
export const contactText = (text: string): string => (/^\/start(\s|$)/.test(text.trim()) ? "Hola" : text);

export class TelegramLinks {
  readonly #o: TelegramLinksOptions;
  readonly #file: string;
  readonly #fetch: typeof fetch;
  readonly #now: () => number;
  readonly #log: (line: string) => void;
  #state: z.output<typeof fileSchema> = { version: 1, links: [], threads: [] };
  #unreadable = false;
  readonly #threads = new Map<string, string>();
  readonly #live = new Map<string, Live>();
  readonly #chats: GuestChats;

  constructor(options: TelegramLinksOptions) {
    this.#o = options;
    this.#file = join(options.dir ?? join(DATA_DIR, "telegram"), "links.json");
    this.#fetch = options.fetch ?? fetch;
    this.#now = options.now ?? Date.now;
    this.#log = options.log ?? console.log;
    try {
      const parsed = fileSchema.safeParse(parseJson(readFileSync(this.#file, "utf8")));
      if (!parsed.success) throw parsed.error;
      this.#state = parsed.data;
      for (const [key, thread] of parsed.data.threads) this.#threads.set(key, thread);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        this.#unreadable = true;
        console.error(`telegram: ignoring unreadable ${this.#file}: ${error instanceof Error ? error.message : "unable to read"}`);
      }
    }
    this.#chats = new GuestChats({ guest: options.guest, threads: this.#threads, now: this.#now, log: this.#log, readEveryMs: options.readEveryMs, saved: () => { try { this.#save(); } catch { /* kept in memory */ } } });
  }

  resume(): void {
    for (const link of this.#state.links) this.#start(link);
  }

  view(botId: string): TelegramView {
    const link = this.#state.links.find((one) => one.botId === botId);
    if (!link) return { status: "off", username: null };
    return { status: this.#live.get(botId)?.refused ? "refused" : "linked", username: link.username };
  }

  #save(): void {
    if (this.#unreadable) throw new TelegramLinkError("The saved Telegram links could not be read. Repair telegram/links.json and restart Unelora before changing them.", 503);
    this.#state.threads = [...this.#threads];
    mkdirSync(dirname(this.#file), { recursive: true, mode: 0o700 });
    writeFileAtomic(this.#file, JSON.stringify(this.#state, null, 2), { mode: 0o600 });
  }

  async #call<T>(token: string, method: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<{ ok: true; result: T } | { ok: false; status: number }> {
    const response = await this.#fetch(`${API}/bot${token}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal });
    const parsed = (await response.json().catch(() => null)) as { ok?: boolean; result?: T } | null;
    return response.ok && parsed?.ok === true ? { ok: true, result: parsed.result as T } : { ok: false, status: response.status };
  }

  /** Links this bot to the Telegram bot whose token was pasted; Telegram checks the token first. */
  async link(botId: string, input: unknown): Promise<TelegramView> {
    if (!this.#o.botName(botId)) throw new TelegramLinkError("No such bot.", 404);
    const parsed = z.object({ token: z.string().trim().regex(TOKEN), language: z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/).default("en") }).strict().safeParse(input ?? {});
    if (!parsed.success) throw new TelegramLinkError("Paste the token @BotFather gave you, like 123456789:AAE…", 400);
    const { token, language } = parsed.data;
    if (this.#state.links.some((one) => one.token === token && one.botId !== botId)) throw new TelegramLinkError("Another bot already answers this Telegram bot.", 409);
    let me;
    try {
      me = await this.#call<{ username?: string; is_bot?: boolean }>(token, "getMe", {});
    } catch {
      throw new TelegramLinkError("Telegram could not be reached. Try again.", 502);
    }
    if (!me.ok || me.result.is_bot !== true) throw new TelegramLinkError(me.ok || me.status === 401 || me.status === 404 ? "Telegram refused this token. Copy it again from @BotFather." : "Telegram could not be reached. Try again.", me.ok || me.status === 401 || me.status === 404 ? 400 : 502);
    const link: Link = { botId, token, username: me.result.username ?? "", language };
    this.#stop(botId);
    this.#state.links = [...this.#state.links.filter((one) => one.botId !== botId), link];
    this.#chats.forget(`${botId}|`);
    this.#save();
    this.#start(link);
    return this.view(botId);
  }

  async unlink(botId: string): Promise<boolean> {
    const link = this.#state.links.find((one) => one.botId === botId);
    if (!link) return false;
    this.#stop(botId);
    this.#state.links = this.#state.links.filter((one) => one.botId !== botId);
    this.#chats.forget(`${botId}|`);
    this.#save();
    return true;
  }

  removeForBot(botId: string): Promise<boolean> {
    return this.unlink(botId);
  }

  stopAll(): void {
    for (const botId of this.#live.keys()) this.#stop(botId);
  }

  #stop(botId: string): void {
    const live = this.#live.get(botId);
    this.#live.delete(botId);
    live?.stop.abort();
  }

  #start(link: Link): void {
    const live: Live = { link, stop: new AbortController(), refused: false };
    this.#live.set(link.botId, live);
    void this.#poll(live).catch((error: unknown) => {
      if (!live.stop.signal.aborted) this.#log(`telegram: polling stopped: ${error instanceof Error ? error.name : "error"}`);
    });
  }

  async #poll(live: Live): Promise<void> {
    const { token } = live.link;
    const signal = live.stop.signal;
    let offset: number | undefined;
    let failures = 0;
    let clearedWebhook = false;
    while (!signal.aborted) {
      let got;
      try {
        got = await this.#call<Update[]>(token, "getUpdates", { timeout: this.#o.pollSeconds ?? POLL_SECONDS, allowed_updates: ["message"], ...(offset !== undefined ? { offset } : {}) }, signal);
      } catch {
        if (signal.aborted) return;
        got = { ok: false as const, status: 0 };
      }
      if (got.ok) {
        failures = 0;
        for (const update of got.result) {
          offset = Math.max(offset ?? 0, update.update_id + 1);
          if (update.message) this.#take(live, update.message);
        }
        continue;
      }
      if (got.status === 401 || got.status === 404) {
        live.refused = true;
        this.#log("telegram: Telegram refused the token; link the bot again");
        return;
      }
      if (got.status === 409 && !clearedWebhook) {
        clearedWebhook = true;
        await this.#call(token, "deleteWebhook", {}, signal).catch(() => {});
        continue;
      }
      const wait = RETRY_MS[Math.min(failures++, RETRY_MS.length - 1)]!;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, wait);
        signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
      });
    }
  }

  #take(live: Live, message: TelegramMessage): void {
    if (message.chat.type !== "private" || message.from?.is_bot || typeof message.text !== "string") return;
    if (message.date * 1000 < this.#now() - STALE_MS) return;
    const { token, botId, language } = live.link;
    const chatId = message.chat.id;
    const alive = () => this.#live.get(botId) === live;
    this.#chats.take(botId, `${botId}|${chatId}`, contactText(message.text), {
      language,
      live: alive,
      typing: () => void this.#call(token, "sendChatAction", { chat_id: chatId, action: "typing" }).catch(() => {}),
      send: async (text) => {
        if (!alive()) return;
        for (const part of telegramParts(text)) {
          const sent = await this.#call(token, "sendMessage", { chat_id: chatId, text: part }).catch(() => ({ ok: false as const, status: 0 }));
          if (!sent.ok) { this.#log(`telegram: a reply was not delivered (${sent.status})`); return; }
        }
      },
    });
  }
}
