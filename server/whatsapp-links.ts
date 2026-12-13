// WhatsApp by QR: a person links a WhatsApp account to one bot by scanning a code, as WhatsApp Web is linked, and the bot
// then answers the people who write to that account in private chats. Groups, broadcasts, channels and the account's
// own chat are never read or answered.
// Security: whoever writes is a stranger. Each contact gets its own fenced, confined conversation, the same a phone line
// opens (server/bot-api-host.ts `outside`): it asks from the start, with none of the bot's saved allowances, so nothing a
// contact writes acts as the owner. The linked session (WhatsApp's keys for this device) lives in its own folder under the
// data folder, mode 700, and is never listed or sent anywhere.
// Who it answers is the owner's choice per link (server/whatsapp-audience.ts): everyone who writes (the default), or only the
// numbers on their customer list, and never a number on their "never answer" list. In list mode someone who isn't on the list
// gets no answer (or the owner's one-line note, once), and the owner is told a new number wrote.
// Known open risk: linking uses WhatsApp Web's protocol through an unofficial library; WhatsApp may end the session or
// restrict the number.
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { writeFileAtomic } from "./atomic.ts";
import { DATA_DIR } from "./config.ts";
import { parseJson } from "./schema.ts";
import type { WhatsAppAudienceView } from "../shared/whatsapp-audience.ts";
import { GuestChats, type GuestBot } from "./guest-chats.ts";
import { AudienceError, WhatsAppAudiences, type PendingAction } from "./whatsapp-audience.ts";

export { PER_CONTACT_HOUR, type GuestBot } from "./guest-chats.ts";

const PART_MAX = 3_500;
const PARTS_MAX = 10;
const SEEN_MAX = 2_000;
const QR_FOR_MS = 3 * 60_000;
/** Lines older than this when they arrive are history WhatsApp replays on connect, not requests. */
const STALE_MS = 2 * 60_000;
/** At most this many "a new number wrote" notices per link in an hour, so a flood of strangers can't flood the owner. */
export const UNKNOWN_NOTICES_HOUR = 10;
/** Once the owner writes in a chat themselves, the bot stays quiet there this long. */
export const HANDOFF_MS = 30 * 60_000;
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
  /** Who this link answers; null until a link exists. */
  audience: WhatsAppAudienceView | null;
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
  /** The phone number behind the chat when WhatsApp gave one (for a LID chat, from its number form). */
  number?: string;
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
  /** Tells the owner that a number not on the customer list wrote, and got no answer. */
  unknown?(botId: string, who: { number: string | null; preview: string }): void;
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
  readonly #quietUntil = new Map<string, number>();
  readonly #chats: GuestChats;
  readonly #audiences: WhatsAppAudiences;
  readonly #notices = new Map<string, number[]>();

  constructor(options: WhatsAppLinksOptions) {
    this.#o = options;
    this.#dir = options.dir ?? join(DATA_DIR, "whatsapp");
    this.#file = join(this.#dir, "links.json");
    this.#now = options.now ?? Date.now;
    this.#log = options.log ?? console.log;
    this.#audiences = new WhatsAppAudiences(this.#dir);
    this.#chats = new GuestChats({ guest: options.guest, threads: this.#threads, now: this.#now, log: this.#log, readEveryMs: options.readEveryMs, saved: () => { try { this.#save(); } catch { /* kept in memory; a later save writes it */ } } });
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
    return { status, qr: status === "scan" ? qrFresh : null, account: link?.account ?? null, audience: link ? this.#audiences.view(link.id) : null };
  }

  #linkOf(botId: string): Link {
    const link = this.#state.links.find((one) => one.botId === botId);
    if (!link) throw new WhatsAppLinkError("Link WhatsApp first.", 404);
    return link;
  }

  #audience<T>(change: () => T): T {
    try {
      return change();
    } catch (error) {
      if (error instanceof AudienceError) throw new WhatsAppLinkError(error.message, error.status);
      throw error;
    }
  }

  /** The owner chooses who this link answers: their customer list or everyone, and the numbers it never answers. */
  setAudience(botId: string, input: unknown): WhatsAppView {
    const link = this.#linkOf(botId);
    this.#audience(() => this.#audiences.set(link.id, input));
    return this.view(botId);
  }

  /** The owner sorts a number that wrote and isn't on the list. */
  sortPending(botId: string, input: unknown): WhatsAppView {
    const link = this.#linkOf(botId);
    const parsed = z.object({ chat: z.string().min(1).max(64), action: z.enum(["customer", "never", "dismiss"]) }).strict().safeParse(input ?? {});
    if (!parsed.success) throw new WhatsAppLinkError("Bad request.", 400);
    this.#audience(() => this.#audiences.sort(link.id, parsed.data.chat, parsed.data.action as PendingAction));
    return this.view(botId);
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
    this.#audience(() => this.#audiences.start(link.id));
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
    this.#chats.forget(`${link.botId}|`);
    this.#audiences.forget(link.id);
    this.#notices.delete(link.id);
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
    if ((this.#quietUntil.get(key) ?? 0) > this.#now()) return;
    const number = line.number ?? null;
    const decision = this.#audiences.decide(live.link.id, line.chat, number);
    if (decision === "never") return;
    if (decision === "unknown") {
      const { first, note } = this.#audiences.unknown(live.link.id, line.chat, number, line.text, this.#now());
      if (first && this.#mayNotice(live.link.id)) this.#o.unknown?.(live.link.botId, { number, preview: line.text.replace(/\s+/g, " ").trim().slice(0, 120) });
      if (note) void this.#say(live, line.chat, note).catch(() => {});
      return;
    }
    this.#chats.take(live.link.botId, key, line.text, {
      language: live.link.language,
      send: (text) => this.#say(live, line.chat, text),
      typing: () => void live.connection?.typing(line.chat).catch(() => {}),
      live: () => this.#live.get(live.link.botId) === live,
    });
  }

  #mayNotice(linkId: string): boolean {
    const since = this.#now() - 60 * 60_000;
    const recent = (this.#notices.get(linkId) ?? []).filter((at) => at > since);
    if (recent.length >= UNKNOWN_NOTICES_HOUR) { this.#notices.set(linkId, recent); return false; }
    recent.push(this.#now());
    this.#notices.set(linkId, recent);
    return true;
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
}
