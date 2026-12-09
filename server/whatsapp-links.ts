// WhatsApp by QR: a person links their own WhatsApp to one bot by scanning a code, as WhatsApp Web is linked, and then
// talks to that bot in their "Message yourself" chat. Only that chat is read; what anyone else writes to the account is
// never read, answered or stored.
// Security: the linked session (WhatsApp's keys for this device) lives in its own folder under the data folder, mode 700,
// and is never listed or sent anywhere. A line in the self chat was written by whoever holds the phone, so it is the
// owner's own request and runs as one (server/bot-api-host.ts `owner`); where no key may act as the owner, it is refused.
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
export const WHATSAPP_REPLY_MARK = "🤖";
const NEW_CONVERSATION = /^\/(new|nuevo|nueva)$/i;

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
  /** Lines in the self chat run as the owner's own request on this server. */
  actsAsOwner: boolean;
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
  /** Linked and connected; `self` is every address of the account's own chat (phone number and LID forms). */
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

/** The owner's own turn (server/bot-api-host.ts `owner`). */
export interface OwnerBot {
  available(): boolean;
  ask(botId: string, message: string, thread?: string): Promise<{ status: number; body: BotApiReply | { error: string } }>;
  read(botId: string, thread: string): BotApiReply | null;
}

/** The card a thread is stopped on. `answerable`: an ordinary permission the owner may answer from their own chat; the
 * cards the app holds for the owner in person (team setup, MCP servers, settings, access) are never answerable here. */
export interface PendingApproval { requestId: string; title: string; detail: string; answerable: boolean }
export interface OwnerApprovals {
  pending(botId: string, threadId: string): PendingApproval | null;
  /** The app's own answer to that card, as the owner pressing Allow or Deny; false when it was refused. */
  answer(botId: string, threadId: string, requestId: string, allow: boolean): Promise<boolean>;
}

const YES = /^(s[ií]|si+|yes|y|ok|okay|dale|claro|aprobar|aprueba|permitir|permite|allow|approve|sim)[.!]*$/i;
const NO = /^(no|n|nop|nope|negar|niega|denegar|rechazar|deny|não|nao)[.!]*$/i;

const PHRASES = {
  en: {
    fresh: "New conversation. What can I do for you?",
    approval: "I need your approval for this. Open the conversation in Unelora to answer.",
    ask: "I need your approval:\n*{title}*{detail}\n\nReply *yes* to allow or *no* to deny.",
    allowed: "Allowed. Carrying on.",
    denied: "Denied.",
    unanswered: "I couldn't answer that approval. Answer it in Unelora.",
    failed: "I couldn't answer that. The reason is in the conversation in Unelora.",
    slow: "This is taking long. I'll keep working; the answer will be in Unelora.",
    never: "I can only act for you on a server that one person uses.",
    empty: "Done.",
  },
  es: {
    fresh: "Conversación nueva. ¿Qué hago por ti?",
    approval: "Necesito tu aprobación para esto. Abre la conversación en Unelora para responder.",
    ask: "Necesito tu aprobación:\n*{title}*{detail}\n\nResponde *sí* para permitir o *no* para negar.",
    allowed: "Permitido. Sigo.",
    denied: "Negado.",
    unanswered: "No pude responder esa aprobación. Respóndela en Unelora.",
    failed: "No pude responder eso. El motivo está en la conversación en Unelora.",
    slow: "Esto está tardando. Sigo trabajando; la respuesta quedará en Unelora.",
    never: "Solo puedo actuar por ti en un servidor que usa una sola persona.",
    empty: "Listo.",
  },
  pt: {
    fresh: "Conversa nova. O que posso fazer por você?",
    approval: "Preciso da sua aprovação para isso. Abra a conversa no Unelora para responder.",
    ask: "Preciso da sua aprovação:\n*{title}*{detail}\n\nResponda *sim* para permitir ou *não* para negar.",
    allowed: "Permitido. Continuando.",
    denied: "Negado.",
    unanswered: "Não consegui responder essa aprovação. Responda no Unelora.",
    failed: "Não consegui responder. O motivo está na conversa no Unelora.",
    slow: "Está demorando. Continuo trabalhando; a resposta ficará no Unelora.",
    never: "Só posso agir por você em um servidor que uma só pessoa usa.",
    empty: "Pronto.",
  },
};
type Phrases = (typeof PHRASES)["en"];
const phrasesFor = (language: string): Phrases => (language.startsWith("es") ? PHRASES.es : language.startsWith("pt") ? PHRASES.pt : PHRASES.en);

/** A reply in WhatsApp-sized parts, each marked as the bot's so the self chat reads as a conversation. */
export function whatsappParts(botName: string, reply: string): string[] {
  const text = reply.trim();
  const parts: string[] = [];
  let rest = text;
  while (rest.length > 0 && parts.length < PARTS_MAX) {
    let cut = rest.length <= PART_MAX ? rest.length : rest.lastIndexOf("\n", PART_MAX);
    if (cut < PART_MAX / 2) cut = PART_MAX;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  return parts.filter(Boolean).map((part, index) => (index === 0 ? `${WHATSAPP_REPLY_MARK} *${botName}*\n${part}` : part));
}

/** Shown in the app instead of the whole number. */
export const maskedNumber = (number: string | null): string | null => (number ? `…${number.replace(/\D/g, "").slice(-4)}` : null);

export interface WhatsAppLinksOptions {
  owner: OwnerBot;
  approvals?: OwnerApprovals;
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
  readonly #awaiting = new Map<string, { threadId: string; requestId: string }>();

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
    return { status, qr: status === "scan" ? qrFresh : null, account: link?.account ?? null, actsAsOwner: this.#o.owner.available() };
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
    if (!line.fromMe || !live.self.has(line.chat)) return;
    if (this.#sent.has(line.id) || this.#seen.has(line.id)) return;
    this.#seen.add(line.id);
    if (this.#seen.size > SEEN_MAX) this.#seen.delete(this.#seen.values().next().value!);
    const text = line.text.trim();
    if (!text || text.startsWith(WHATSAPP_REPLY_MARK)) return;
    if (line.at < Math.max(live.startedAt, live.link.linkedAt ?? 0) - STALE_MS) return;
    const key = `${live.link.botId}|${line.chat}`;
    const awaiting = this.#awaiting.get(key);
    if (awaiting && (YES.test(text) || NO.test(text))) {
      this.#awaiting.delete(key);
      void this.#decide(live, line.chat, awaiting, YES.test(text)).catch((error: unknown) => this.#log(`whatsapp: ${error instanceof Error ? error.message : String(error)}`));
      return;
    }
    const run = (this.#queues.get(key) ?? Promise.resolve()).then(() => this.#answer(live, line.chat, text))
      .catch((error: unknown) => this.#log(`whatsapp: ${error instanceof Error ? error.message : String(error)}`));
    this.#queues.set(key, run);
    void run.finally(() => { if (this.#queues.get(key) === run) this.#queues.delete(key); });
  }

  async #say(live: Live, chat: string, text: string): Promise<void> {
    const connection = live.connection;
    if (!connection) return;
    const name = this.#o.botName(live.link.botId) ?? "Unelora";
    for (const part of whatsappParts(name, text)) {
      const id = await connection.send(chat, part);
      if (id) {
        this.#sent.add(id);
        if (this.#sent.size > SEEN_MAX) this.#sent.delete(this.#sent.values().next().value!);
      }
    }
  }

  async #decide(live: Live, chat: string, card: { threadId: string; requestId: string }, allow: boolean): Promise<void> {
    const say = phrasesFor(live.link.language);
    const still = this.#o.approvals?.pending(live.link.botId, card.threadId);
    const answered = still?.requestId === card.requestId && still.answerable && this.#o.approvals ? await this.#o.approvals.answer(live.link.botId, card.threadId, card.requestId, allow) : false;
    await this.#say(live, chat, answered ? (allow ? say.allowed : say.denied) : say.unanswered);
  }

  async #answer(live: Live, chat: string, text: string): Promise<void> {
    const botId = live.link.botId;
    const say = phrasesFor(live.link.language);
    const key = `${botId}|${chat}`;
    if (NEW_CONVERSATION.test(text)) {
      this.#threads.delete(key);
      try { this.#save(); } catch { /* kept in memory */ }
      await this.#say(live, chat, say.fresh);
      return;
    }
    if (!this.#o.owner.available()) { await this.#say(live, chat, say.never); return; }
    void live.connection?.typing(chat).catch(() => {});
    let thread = this.#threads.get(key);
    let answer = await this.#o.owner.ask(botId, text, thread);
    if (answer.status === 404 && thread) {
      thread = undefined;
      answer = await this.#o.owner.ask(botId, text);
    }
    const body = answer.body;
    if ("error" in body) { await this.#say(live, chat, answer.status === 403 ? say.never : say.failed); return; }
    if (body.thread !== thread) {
      this.#threads.delete(key);
      this.#threads.set(key, body.thread);
      while (this.#threads.size > THREADS_MAX) this.#threads.delete(this.#threads.keys().next().value!);
      try { this.#save(); } catch { /* kept in memory */ }
    }
    if ("reply" in body) { await this.#say(live, chat, body.reply || say.empty); return; }
    let told: string | null = null;
    const tell = async () => {
      const card = this.#o.approvals?.pending(botId, body.thread) ?? null;
      const id = card?.requestId ?? "?";
      if (told === id) return;
      told = id;
      if (card?.answerable) {
        this.#awaiting.set(key, { threadId: body.thread, requestId: card.requestId });
        const detail = card.detail.trim() ? `\n${card.detail.trim().slice(0, 600)}` : "";
        await this.#say(live, chat, say.ask.replace("{title}", card.title.trim().slice(0, 200) || "?").replace("{detail}", detail));
      } else {
        this.#awaiting.delete(key);
        await this.#say(live, chat, say.approval);
      }
    };
    if (body.status === "needs_approval") await tell();
    const until = this.#now() + GIVE_UP_MS;
    while (this.#now() < until && this.#live.get(botId) === live) {
      await new Promise((resolve) => setTimeout(resolve, this.#o.readEveryMs ?? READ_EVERY_MS));
      const state = this.#o.owner.read(botId, body.thread);
      if (!state) { this.#awaiting.delete(key); return; }
      if ("reply" in state) { this.#awaiting.delete(key); await this.#say(live, chat, state.reply || say.empty); return; }
      if (state.status === "needs_approval") await tell();
      else {
        told = null;
        this.#awaiting.delete(key);
        void live.connection?.typing(chat).catch(() => {});
      }
    }
    this.#awaiting.delete(key);
    if (this.#live.get(botId) === live) await this.#say(live, chat, say.slow);
  }
}
