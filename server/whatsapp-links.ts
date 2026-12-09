// WhatsApp by QR: a person links a WhatsApp account to one bot by scanning a code, as WhatsApp Web is linked, and the bot
// then answers the people who write to that account in private chats. Groups, broadcasts, channels and the account's
// own chat are never read or answered.
// Security: whoever writes is a stranger. Each contact gets its own fenced, confined conversation, the same a phone line
// opens (server/bot-api-host.ts `outside`): it asks from the start, with none of the bot's saved allowances, so nothing a
// contact writes acts as the owner. The linked session (WhatsApp's keys for this device) lives in its own folder under the
// data folder, mode 700, and is never listed or sent anywhere.
// Known open risk: linking uses WhatsApp Web's protocol through an unofficial library; WhatsApp may end the session or
// restrict the number.
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";

import type { BotApiReply } from "../shared/bot-api.ts";
import { writeFileAtomic } from "./atomic.ts";
import { DATA_DIR } from "./config.ts";
import { parseJson } from "./schema.ts";

const PART_MAX = 3_500;
const PARTS_MAX = 10;
const SEEN_MAX = 2_000;
const THREADS_MAX = 500;
const READ_EVERY_MS = 2_500;
const GIVE_UP_MS = 60 * 60_000;
const QR_FOR_MS = 3 * 60_000;
/** Lines older than this when they arrive are history WhatsApp replays on connect, not requests. */
const STALE_MS = 2 * 60_000;
/** Once the owner writes in a chat themselves, the bot stays quiet there this long. */
export const HANDOFF_MS = 30 * 60_000;
/** A contact who wrote nothing for this long starts a new conversation. */
const FRESH_AFTER_MS = 24 * 60 * 60_000;
/** Each contact may start this many turns an hour: every turn is paid for. */
export const PER_CONTACT_HOUR = 30;
const HOUR_MS = 60 * 60_000;
/** A private chat, by phone number or by WhatsApp's LID; never a group, broadcast, status or channel. */
export const privateChat = (chat: string): boolean => /^\d+(:\d+)?@(s\.whatsapp\.net|lid)$/.test(chat);

const linkSchema = z.object({
  botId: z.string().regex(/^[\w-]{1,128}$/),
  id: z.uuid(),
  language: z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/),
  linkedAt: z.number().optional(),
  account: z.string().max(32).optional(),
});
const fileSchema = z.object({
  version: z.literal(1),
  links: z.array(linkSchema),
  threads: z.array(z.tuple([z.string(), z.string()])),
});
type Link = z.output<typeof linkSchema>;

export type WhatsAppStatus = "off" | "starting" | "scan" | "linked" | "logged_out";
export interface WhatsAppView {
  status: WhatsAppStatus;
  qr: string | null;
  account: string | null;
}

export class WhatsAppLinkError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/** One line WhatsApp delivered to the linked device. */
export interface WhatsAppLine {
  id: string;
  chat: string;
  fromMe: boolean;
  text: string;
  at: number;
}

export interface WhatsAppEvents {
  qr(code: string): void;
  /** Linked and connected; `chats` is every address of the account's own chat (phone number and LID forms). */
  open(self: { chats: string[]; number: string | null }): void;
  /** `loggedOut`: the phone removed this device, so the folder's keys are dead. */
  closed(loggedOut: boolean): void;
  line(line: WhatsAppLine): void;
}

export interface WhatsAppConnection {
  send(chat: string, text: string): Promise<string | undefined>;
  typing(chat: string): Promise<void>;
  logout(): Promise<void>;
  stop(): void;
}

export type ConnectWhatsApp = (folder: string, events: WhatsAppEvents) => Promise<WhatsAppConnection>;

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
const phrasesFor = (language: string): Phrases => (language.startsWith("es") ? PHRASES.es : language.startsWith("pt") ? PHRASES.pt : PHRASES.en);

/** A reply in WhatsApp-sized parts. */
export function whatsappParts(reply: string): string[] {
  const text = reply.trim();
  const parts: string[] = [];
  let rest = text;
  while (rest.length > 0 && parts.length < PARTS_MAX) {
    let cut = rest.length <= PART_MAX ? rest.length : rest.lastIndexOf("\n", PART_MAX);
    if (cut < PART_MAX / 2) cut = PART_MAX;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  return parts.filter(Boolean);
}

/** Shown in the app instead of the whole number. */
export const maskedNumber = (number: string | null): string | null => (number ? `…${number.replace(/\D/g, "").slice(-4)}` : null);

export interface WhatsAppLinksOptions {
  guest: GuestBot;
  connect: ConnectWhatsApp;
  botName(botId: string): string | null;
  dir?: string;
  now?: () => number;
  log?: (line: string) => void;
  readEveryMs?: number;
}

interface Live {
  link: Link;
  status: WhatsAppStatus;
  qr: string | null;
  qrAt: number;
  self: Set<string>;
  connection: WhatsAppConnection | null;
  startedAt: number;
}

export class WhatsAppLinks {
  readonly #o: WhatsAppLinksOptions;
  readonly #dir: string;
  readonly #file: string;
  readonly #now: () => number;
  readonly #log: (line: string) => void;
  #state: z.output<typeof fileSchema> = { version: 1, links: [], threads: [] };
  #unreadable = false;
  readonly #threads = new Map<string, string>();
  readonly #live = new Map<string, Live>();
  readonly #seen = new Set<string>();
  readonly #sent = new Set<string>();
  readonly #queues = new Map<string, Promise<void>>();
  readonly #quietUntil = new Map<string, number>();
  readonly #lastAt = new Map<string, number>();
  readonly #turns = new Map<string, number[]>();

  constructor(options: WhatsAppLinksOptions) {
    this.#o = options;
    this.#dir = options.dir ?? join(DATA_DIR, "whatsapp");
    this.#file = join(this.#dir, "links.json");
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
        console.error(`whatsapp: ignoring unreadable ${this.#file}: ${error instanceof Error ? error.message : "unable to read"}`);
      }
    }
  }

  /** Connects every saved link again, as the server starts. */
  resume(): void {
    for (const link of this.#state.links) if (link.linkedAt !== undefined) void this.#start(link);
  }

  view(botId: string): WhatsAppView {
    const live = this.#live.get(botId);
    const link = this.#state.links.find((one) => one.botId === botId);
    const qrFresh = live?.qr && this.#now() - live.qrAt < QR_FOR_MS ? live.qr : null;
    const status: WhatsAppStatus = live ? (live.status === "scan" && !qrFresh ? "starting" : live.status) : link ? "starting" : "off";
    return { status, qr: status === "scan" ? qrFresh : null, account: link?.account ?? null };
  }

  #folder(link: Link): string {
    return join(this.#dir, link.id);
  }

  #save(): void {
    if (this.#unreadable) throw new WhatsAppLinkError("The saved WhatsApp links could not be read. Repair whatsapp/links.json and restart Unelora before changing them.", 503);
    this.#state.threads = [...this.#threads];
    mkdirSync(dirname(this.#file), { recursive: true, mode: 0o700 });
    writeFileAtomic(this.#file, JSON.stringify(this.#state, null, 2), { mode: 0o600 });
  }

  /** Starts linking this bot: the view shows a QR to scan until the phone links it. */
  async link(botId: string, input: unknown): Promise<WhatsAppView> {
    if (!this.#o.botName(botId)) throw new WhatsAppLinkError("No such bot.", 404);
    const parsed = z.object({ language: z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/).default("en") }).strict().safeParse(input ?? {});
    if (!parsed.success) throw new WhatsAppLinkError("Bad request.", 400);
    const existing = this.#state.links.find((one) => one.botId === botId);
    if (existing?.linkedAt !== undefined) return this.view(botId);
    if (existing) {
      this.#stop(botId);
      void this.#start(existing);
      return this.view(botId);
    }
    const link: Link = { botId, id: randomUUID(), language: parsed.data.language };
    this.#state.links.push(link);
    this.#save();
    await this.#start(link);
    return this.view(botId);
  }

  /** Unlinks this bot: the phone forgets the device and its keys are deleted here. */
  async unlink(botId: string): Promise<boolean> {
    const link = this.#state.links.find((one) => one.botId === botId);
    if (!link) return false;
    const live = this.#live.get(botId);
    if (live?.connection && live.status === "linked") await live.connection.logout().catch(() => {});
    this.#forget(link);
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
    live?.connection?.stop();
  }

  #forget(link: Link): void {
    this.#stop(link.botId);
    this.#state.links = this.#state.links.filter((one) => one.id !== link.id);
    for (const key of this.#threads.keys()) if (key.startsWith(`${link.botId}|`)) this.#threads.delete(key);
    rmSync(this.#folder(link), { recursive: true, force: true });
    this.#save();
  }

  async #start(link: Link): Promise<void> {
    const folder = this.#folder(link);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const live: Live = { link, status: "starting", qr: null, qrAt: 0, self: new Set(), connection: null, startedAt: this.#now() };
    this.#live.set(link.botId, live);
    const current = () => this.#live.get(link.botId) === live;
    try {
      live.connection = await this.#o.connect(folder, {
        qr: (code) => { if (!current()) return; live.status = "scan"; live.qr = code; live.qrAt = this.#now(); },
        open: ({ chats, number }) => {
          if (!current()) return;
          live.status = "linked";
          live.qr = null;
          live.self = new Set(chats);
          const saved = this.#state.links.find((one) => one.id === link.id);
          if (saved && (saved.linkedAt === undefined || (number && saved.account !== maskedNumber(number)))) {
            saved.linkedAt ??= this.#now();
            if (number) saved.account = maskedNumber(number) ?? undefined;
            try { this.#save(); } catch { /* kept in memory; a later save writes it */ }
          }
        },
        closed: (loggedOut) => {
          if (!current()) return;
          if (!loggedOut) return;
          this.#log("whatsapp: the phone removed this linked device");
          live.status = "logged_out";
          live.connection?.stop();
          live.connection = null;
          rmSync(folder, { recursive: true, force: true });
          const saved = this.#state.links.find((one) => one.id === link.id);
          if (saved) { delete saved.linkedAt; delete saved.account; try { this.#save(); } catch { /* as above */ } }
        },
        line: (line) => { if (current()) this.#take(live, line); },
      });
      if (!current()) live.connection.stop();
    } catch (error) {
      this.#log(`whatsapp: could not start: ${error instanceof Error ? error.message : String(error)}`);
      if (current()) live.status = "off";
    }
  }

  #take(live: Live, line: WhatsAppLine): void {
    if (!privateChat(line.chat) || live.self.has(line.chat)) return;
    if (this.#sent.has(line.id) || this.#seen.has(line.id)) return;
    this.#seen.add(line.id);
    if (this.#seen.size > SEEN_MAX) this.#seen.delete(this.#seen.values().next().value!);
    if (line.at < Math.max(live.startedAt, live.link.linkedAt ?? 0) - STALE_MS) return;
    const key = `${live.link.botId}|${line.chat}`;
    if (line.fromMe) {
      this.#quietUntil.set(key, this.#now() + HANDOFF_MS);
      if (this.#quietUntil.size > SEEN_MAX) this.#quietUntil.delete(this.#quietUntil.keys().next().value!);
      return;
    }
    const text = line.text.trim();
    if (!text || (this.#quietUntil.get(key) ?? 0) > this.#now() || !this.#withinLimit(key)) return;
    const run = (this.#queues.get(key) ?? Promise.resolve()).then(() => this.#answer(live, line.chat, text))
      .catch((error: unknown) => this.#log(`whatsapp: ${error instanceof Error ? error.message : String(error)}`));
    this.#queues.set(key, run);
    void run.finally(() => { if (this.#queues.get(key) === run) this.#queues.delete(key); });
  }

  #withinLimit(key: string): boolean {
    const since = this.#now() - HOUR_MS;
    const times = (this.#turns.get(key) ?? []).filter((at) => at > since);
    const ok = times.length < PER_CONTACT_HOUR;
    if (ok) times.push(this.#now());
    this.#turns.set(key, times);
    if (this.#turns.size > SEEN_MAX) this.#turns.delete(this.#turns.keys().next().value!);
    if (!ok) this.#log("whatsapp: a contact wrote too many messages this hour");
    return ok;
  }

  async #say(live: Live, chat: string, text: string): Promise<void> {
    const connection = live.connection;
    if (!connection || (this.#quietUntil.get(`${live.link.botId}|${chat}`) ?? 0) > this.#now()) return;
    for (const part of whatsappParts(text)) {
      const id = await connection.send(chat, part);
      if (id) {
        this.#sent.add(id);
        if (this.#sent.size > SEEN_MAX) this.#sent.delete(this.#sent.values().next().value!);
      }
    }
  }

  #remember(key: string, thread: string | undefined): void {
    if (thread === undefined) { this.#threads.delete(key); return; }
    this.#threads.delete(key);
    this.#threads.set(key, thread);
    while (this.#threads.size > THREADS_MAX) this.#threads.delete(this.#threads.keys().next().value!);
  }

  async #answer(live: Live, chat: string, text: string): Promise<void> {
    const botId = live.link.botId;
    const say = phrasesFor(live.link.language);
    const key = `${botId}|${chat}`;
    const last = this.#lastAt.get(key);
    this.#lastAt.set(key, this.#now());
    if (this.#lastAt.size > THREADS_MAX) this.#lastAt.delete(this.#lastAt.keys().next().value!);
    let thread = last !== undefined && this.#now() - last > FRESH_AFTER_MS ? undefined : this.#threads.get(key);
    void live.connection?.typing(chat).catch(() => {});
    let answer = await this.#o.guest.ask(botId, text, thread);
    if (answer.status === 404 && thread) {
      thread = undefined;
      answer = await this.#o.guest.ask(botId, text);
    }
    const body = answer.body;
    if ("error" in body) { await this.#say(live, chat, say.failed); return; }
    if (body.thread !== this.#threads.get(key)) {
      this.#remember(key, body.thread);
      try { this.#save(); } catch { /* kept in memory */ }
    }
    if ("reply" in body) { if (body.reply.trim()) await this.#say(live, chat, body.reply); return; }
    let toldChecking = false;
    const until = this.#now() + GIVE_UP_MS;
    while (this.#live.get(botId) === live) {
      if (body.status === "needs_approval" && !toldChecking) { toldChecking = true; await this.#say(live, chat, say.checking); }
      if (this.#now() >= until) return;
      await new Promise((resolve) => setTimeout(resolve, this.#o.readEveryMs ?? READ_EVERY_MS));
      const state = this.#o.guest.read(botId, body.thread);
      if (!state) return;
      if ("reply" in state) { if (state.reply.trim()) await this.#say(live, chat, state.reply); return; }
      if (state.status === "needs_approval") { if (!toldChecking) { toldChecking = true; await this.#say(live, chat, say.checking); } }
      else void live.connection?.typing(chat).catch(() => {});
    }
  }
}
