// Who each WhatsApp link answers (shared/whatsapp-audience.ts): only the owner's customers, or everyone who writes, and never
// a number on the "never answer" list. A link made before these lists existed keeps answering everyone until the owner
// chooses; a new link starts on "only my customers", because WhatsApp does not tell a linked device which numbers are the
// owner's saved contacts, so family and friends cannot be told apart from customers on its own.
// Security: the lists are phone numbers, so they are sealed (AES-256-GCM) under a key of their own, a 0600 file beside them,
// as the Vault is (server/vault-store.ts). A file that cannot be read or opened answers nobody in list mode and refuses
// changes, rather than falling back to answering everyone.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

import { AUDIENCE_LIST_MAX, AUDIENCE_NOTE_MAX, AUDIENCE_PENDING_MAX, AUDIENCE_PREVIEW_MAX, audienceEntry, type WhatsAppAudienceView } from "../shared/whatsapp-audience.ts";
import { writeFileAtomic } from "./atomic.ts";
import { parseJson } from "./schema.ts";

export const AUDIENCE_FILE = "audience.json.enc";
export const AUDIENCE_KEY_FILE = "audience-key";

const entrySchema = z.string().max(40).refine((value) => audienceEntry(value) === value);
const pendingSchema = z.object({ chat: z.string().max(64), number: z.string().regex(/^\d{6,15}$/).nullable(), at: z.number(), count: z.number().int().min(1), preview: z.string().max(AUDIENCE_PREVIEW_MAX), noted: z.boolean() });
const audienceSchema = z.object({
  mode: z.enum(["list", "everyone"]),
  customers: z.array(entrySchema).max(AUDIENCE_LIST_MAX),
  never: z.array(entrySchema).max(AUDIENCE_LIST_MAX),
  note: z.string().max(AUDIENCE_NOTE_MAX),
  pending: z.array(pendingSchema).max(AUDIENCE_PENDING_MAX),
});
const fileSchema = z.object({ version: z.literal(1), links: z.record(z.string(), audienceSchema) });
type Audience = z.output<typeof audienceSchema>;
type Pending = z.output<typeof pendingSchema>;

/** What the owner sends from the card: the lists may hold numbers written any usual way; each is checked one by one. */
const inputSchema = z.object({
  mode: z.enum(["list", "everyone"]),
  customers: z.array(z.string().max(64)).max(AUDIENCE_LIST_MAX),
  never: z.array(z.string().max(64)).max(AUDIENCE_LIST_MAX),
  note: z.string().max(AUDIENCE_NOTE_MAX).default(""),
}).strict();

export class AudienceError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export type AudienceDecision = "answer" | "never" | "unknown";
export type PendingAction = "customer" | "never" | "dismiss";

const fresh = (mode: Audience["mode"]): Audience => ({ mode, customers: [], never: [], note: "", pending: [] });
/** Answers nobody it does not know: what a link gets when its lists cannot be read. */
const LOCKED: Audience = fresh("list");
const EVERYONE: Audience = fresh("everyone");

/** The same number, written with or without its country code: the shorter one, 7 digits or more, ends the longer one. */
function sameNumber(a: string, b: string): boolean {
  if (a === b) return true;
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  return short.length >= 7 && long.endsWith(short);
}

function entries(raw: readonly string[], field: string): string[] {
  const out: string[] = [];
  for (const one of raw) {
    if (!one.trim()) continue;
    const entry = audienceEntry(one);
    if (!entry) throw new AudienceError(`"${one.slice(0, 40)}" in ${field} is not a phone number with its country code.`, 400);
    if (!out.includes(entry)) out.push(entry);
  }
  return out;
}

function seal(text: string, key: Buffer): Buffer {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  const body = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  return Buffer.concat([nonce, body, cipher.getAuthTag()]);
}

function unseal(data: Buffer, key: Buffer): string {
  if (data.length < 29) throw new Error("too short");
  const decipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
  decipher.setAuthTag(data.subarray(data.length - 16));
  return Buffer.concat([decipher.update(data.subarray(12, data.length - 16)), decipher.final()]).toString("utf8");
}

export class WhatsAppAudiences {
  readonly #dir: string;
  readonly #file: string;
  readonly #keyFile: string;
  #links: Record<string, Audience> = {};
  #unreadable = false;
  #key: Buffer | null = null;

  constructor(dir: string) {
    this.#dir = dir;
    this.#file = join(dir, AUDIENCE_FILE);
    this.#keyFile = join(dir, AUDIENCE_KEY_FILE);
    let data: Buffer;
    try {
      data = readFileSync(this.#file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") this.#lock(error);
      return;
    }
    try {
      const parsed = fileSchema.safeParse(parseJson(unseal(data, this.#readKey())));
      if (!parsed.success) throw parsed.error;
      this.#links = parsed.data.links;
    } catch (error) {
      this.#lock(error);
    }
  }

  #lock(error: unknown): void {
    this.#unreadable = true;
    console.error(`whatsapp: the customer lists in ${this.#file} could not be opened, so linked numbers answer nobody new: ${error instanceof Error ? error.message : "unable to read"}`);
  }

  #readKey(): Buffer {
    if (this.#key) return this.#key;
    const key = Buffer.from(readFileSync(this.#keyFile, "utf8").trim(), "hex");
    if (key.length !== 32) throw new Error("the key file is damaged");
    this.#key = key;
    return key;
  }

  #save(): void {
    if (this.#unreadable) throw new AudienceError("The WhatsApp customer lists could not be opened. Restore whatsapp/audience.json.enc and its key, then restart Unelora, before changing them.", 503);
    mkdirSync(this.#dir, { recursive: true, mode: 0o700 });
    if (!this.#key) {
      try {
        this.#readKey();
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new AudienceError("The key for the WhatsApp customer lists is damaged.", 503);
        const key = randomBytes(32);
        writeFileAtomic(this.#keyFile, key.toString("hex"), { mode: 0o600 });
        this.#key = key;
      }
    }
    writeFileAtomic(this.#file, seal(JSON.stringify({ version: 1, links: this.#links }), this.#key!), { mode: 0o600 });
  }

  /** The rule a link follows now. */
  rule(linkId: string): Audience {
    if (this.#unreadable) return LOCKED;
    return this.#links[linkId] ?? EVERYONE;
  }

  view(linkId: string): WhatsAppAudienceView {
    const { mode, customers, never, note, pending } = this.rule(linkId);
    return { mode, customers: [...customers], never: [...never], note, pending: pending.map(({ noted: _noted, ...shown }) => ({ ...shown })) };
  }

  /** A new link starts on "only my customers". */
  start(linkId: string): void {
    if (this.#unreadable || this.#links[linkId]) return;
    this.#links[linkId] = fresh("list");
    this.#save();
  }

  set(linkId: string, input: unknown): WhatsAppAudienceView {
    const parsed = inputSchema.safeParse(input ?? {});
    if (!parsed.success) throw new AudienceError("Bad request.", 400);
    const customers = entries(parsed.data.customers, "the customer list");
    const never = entries(parsed.data.never, "the never-answer list");
    const before = this.rule(linkId);
    const placed = (one: Pending) => [...customers, ...never].some((entry) => entry === one.chat || (one.number !== null && sameNumber(entry, one.number)));
    this.#links[linkId] = { mode: parsed.data.mode, customers, never, note: parsed.data.note.trim(), pending: before.pending.filter((one) => !placed(one)) };
    this.#save();
    return this.view(linkId);
  }

  /** The owner sorts a number that wrote: a customer, never answer, or just off the list. */
  sort(linkId: string, chat: string, action: PendingAction): WhatsAppAudienceView {
    const audience = this.#links[linkId];
    const one = audience?.pending.find((entry) => entry.chat === chat);
    if (!audience || !one) throw new AudienceError("That number is no longer waiting.", 404);
    const entry = one.number ?? one.chat;
    if (action === "customer" && !audience.customers.includes(entry)) {
      if (audience.customers.length >= AUDIENCE_LIST_MAX) throw new AudienceError("The customer list is full.", 400);
      audience.customers.push(entry);
    }
    if (action === "never" && !audience.never.includes(entry)) {
      if (audience.never.length >= AUDIENCE_LIST_MAX) throw new AudienceError("The never-answer list is full.", 400);
      audience.never.push(entry);
    }
    audience.pending = audience.pending.filter((entry) => entry !== one);
    this.#save();
    return this.view(linkId);
  }

  forget(linkId: string): void {
    if (!(linkId in this.#links)) return;
    delete this.#links[linkId];
    try { this.#save(); } catch { /* the link is gone either way; its lists go with the next save */ }
  }

  /** Whether the bot answers this chat. The never list wins over everything, in either mode. */
  decide(linkId: string, chat: string, number: string | null): AudienceDecision {
    const audience = this.rule(linkId);
    const matches = (list: readonly string[]) => list.some((entry) => entry === chat || (number !== null && sameNumber(entry, number)));
    if (matches(audience.never)) return "never";
    if (audience.mode === "everyone") return "answer";
    return audience.customers.some((entry) => entry === chat || entry === number) ? "answer" : "unknown";
  }

  /** Someone not on the list wrote. `first`: the owner hasn't been told about this number yet. `note`: the line to send them,
   * once, when the owner set one. Kept in memory alone when the lists can't be opened. */
  unknown(linkId: string, chat: string, number: string | null, text: string, at: number): { first: boolean; note: string | null } {
    const audience = this.#unreadable ? null : this.#links[linkId];
    if (!audience) return { first: false, note: null };
    const preview = text.replace(/\s+/g, " ").trim().slice(0, AUDIENCE_PREVIEW_MAX);
    const found = audience.pending.find((one) => one.chat === chat);
    let first = false;
    let note: string | null = null;
    if (found) {
      found.count++;
      found.at = at;
      found.preview = preview;
    } else {
      first = true;
      audience.pending.unshift({ chat, number, at, count: 1, preview, noted: false });
      if (audience.pending.length > AUDIENCE_PENDING_MAX) audience.pending.length = AUDIENCE_PENDING_MAX;
    }
    const entry = found ?? audience.pending[0]!;
    if (audience.note && !entry.noted) { entry.noted = true; note = audience.note; }
    try { this.#save(); } catch { /* kept in memory; a later save writes it */ }
    return { first, note };
  }
}
