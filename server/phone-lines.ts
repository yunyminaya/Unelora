// Phone lines: a Twilio number given to one bot. People text it (SMS, WhatsApp) or call it, and that bot answers, in a
// fenced, confined thread per caller, as a Bot API call from outside would be (server/bot-api-host.ts `outside`).
// Security: the account's auth token is kept in this file alone (mode 600), never listed, logged or sent anywhere but
// api.twilio.com. Every webhook must carry Twilio's signature for this server's own public hooks address and this
// account, or it is refused before it is read. Who may reach a line is the owner's choice per line.
import { createHmac, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname, join } from "node:path";
import { z } from "zod";

import type { BotApiReply } from "../shared/bot-api.ts";
import { writeFileAtomic } from "./atomic.ts";
import { DATA_DIR } from "./config.ts";
import { parseJson } from "./schema.ts";

const TWILIO_API = "https://api.twilio.com/2010-04-01";
const BODY_MAX = 64 * 1024;
const SMS_PART = 1_500;
const SPOKEN_MAX = 1_500;
const SEEN_MAX = 5_000;
const THREADS_MAX = 5_000;
const WAIT_ROUNDS = 25;
const HOUR_MS = 60 * 60_000;
const SMS_READ_MS = 3_000;
const SMS_GIVE_UP_MS = 5 * 60_000;
export const PHONE_PER_HOUR = 30;

const SID = /^AC[0-9a-f]{32}$/;
const TOKEN = /^[0-9a-f]{32}$/;
const NUMBER_SID = /^PN[0-9a-f]{32}$/;
const E164 = /^\+\d{6,15}$/;
const CALL_SID = /^CA[0-9a-f]{32}$/;
const PATHS = ["/hooks/twilio/sms", "/hooks/twilio/voice", "/hooks/twilio/voice/heard", "/hooks/twilio/voice/wait"] as const;

const lineSchema = z.object({
  number: z.string().regex(E164),
  numberSid: z.string().regex(NUMBER_SID),
  botId: z.string().regex(/^[\w-]{1,128}$/),
  /** "anyone", or the numbers that may text or call it. */
  allowFrom: z.union([z.literal("anyone"), z.array(z.string().regex(E164)).max(500)]),
  language: z.string().regex(/^[a-z]{2}-[A-Z]{2}$/),
  greeting: z.string().max(300),
});
const fileSchema = z.object({
  version: z.literal(1),
  account: z.object({ sid: z.string().regex(SID), token: z.string().regex(TOKEN) }).optional(),
  lines: z.array(lineSchema),
  threads: z.array(z.tuple([z.string(), z.string()])),
});

export type PhoneLine = z.output<typeof lineSchema>;
export const lineInputSchema = z.object({
  numberSid: z.string().regex(NUMBER_SID),
  allowFrom: z.union([z.literal("anyone"), z.array(z.string().trim().regex(E164, "give each number as +15551234567")).min(1).max(500)]),
  language: z.string().regex(/^[a-z]{2}-[A-Z]{2}$/).default("es-US"),
  greeting: z.string().trim().max(300).default(""),
}).strict();

export class PhoneLineError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/** Twilio's request signature: HMAC-SHA1 of the full URL followed by each POST field's name and value, sorted by name. */
export function twilioSignature(authToken: string, url: string, fields: URLSearchParams): string {
  let data = url;
  for (const name of [...new Set(fields.keys())].sort()) for (const value of fields.getAll(name)) data += name + value;
  return createHmac("sha1", authToken).update(data, "utf8").digest("base64");
}

function signatureValid(authToken: string, url: string, fields: URLSearchParams, given: string | undefined): boolean {
  if (!given) return false;
  const expected = Buffer.from(twilioSignature(authToken, url, fields));
  const actual = Buffer.from(given);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

const XML_UNSAFE: Record<string, string> = { "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" };

/** Text for TwiML: escaped, and without the control characters XML 1.0 cannot carry. */
export function xml(text: string): string {
  let out = "";
  for (const char of text) {
    const code = char.codePointAt(0)!;
    if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) continue;
    out += XML_UNSAFE[char] ?? char;
  }
  return out;
}

const PHRASES = {
  en: { busy: "Sorry, I can't answer right now. Please try again in a moment.", bye: "Goodbye.", again: "Sorry, I didn't catch that.", later: "Please call again later.", more: "How else can I help?", slow: "Sorry, this is taking too long. Please call again.", none: "I have no answer for that.", greeting: "Hello, how can I help you?", check: "I need to check that with the team. We'll get back to you." },
  es: { busy: "Lo siento, ahora no puedo responder. Inténtalo de nuevo en un momento.", bye: "Adiós.", again: "Perdona, no te entendí.", later: "Por favor, llama más tarde.", more: "¿En qué más te puedo ayudar?", slow: "Lo siento, está tardando demasiado. Llámanos de nuevo, por favor.", none: "No tengo una respuesta para eso.", greeting: "Hola, ¿en qué te puedo ayudar?", check: "Tengo que consultarlo con el equipo. Te responderemos pronto." },
};
type Phrases = (typeof PHRASES)["en"];
const phrasesFor = (language: string): Phrases => (language.startsWith("es-") ? PHRASES.es : PHRASES.en);

const numberOf = (address: string) => address.replace(/^whatsapp:/, "");
/** Shown in logs instead of a caller's number. */
export const masked = (address: string) => `${address.startsWith("whatsapp:") ? "whatsapp:" : ""}…${numberOf(address).slice(-4)}`;

function smsParts(reply: string): string[] {
  const text = reply.trim();
  const parts: string[] = [];
  for (let at = 0; at < text.length && parts.length < 5; at += SMS_PART) parts.push(text.slice(at, at + SMS_PART));
  return parts;
}

function spoken(reply: string, none: string): string {
  return reply.replace(/```[\s\S]*?```/g, " ").replace(/[*_`#>]/g, "").replace(/\s+/g, " ").trim().slice(0, SPOKEN_MAX) || none;
}

/** The fenced turn a message from outside starts (server/bot-api-host.ts `outside`). */
export interface OutsideBot {
  ask(botId: string, message: string, thread?: string): Promise<{ status: number; body: BotApiReply | { error: string } }>;
  read(botId: string, thread: string): BotApiReply | null;
}

export interface PhoneLinesOptions {
  bots: OutsideBot;
  /** The webhook receiver's public base; a line is only given out when it is https. */
  hooksBaseUrl(): string;
  botExists(botId: string): boolean;
  file?: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  log?: (line: string) => void;
  readEveryMs?: number;
}

type Call = { botId: string; thread?: string; done: string | null; rounds: number };

export class PhoneLines {
  readonly #file: string;
  readonly #o: PhoneLinesOptions;
  readonly #fetch: typeof fetch;
  readonly #now: () => number;
  readonly #log: (line: string) => void;
  #state: z.output<typeof fileSchema> = { version: 1, lines: [], threads: [] };
  #unreadable = false;
  readonly #threads = new Map<string, string>();
  readonly #seen = new Set<string>();
  readonly #queues = new Map<string, Promise<void>>();
  readonly #calls = new Map<string, Call>();
  readonly #counts = new Map<string, number[]>();

  constructor(options: PhoneLinesOptions) {
    this.#o = options;
    this.#file = options.file ?? join(DATA_DIR, "phone-lines.json");
    this.#fetch = options.fetchImpl ?? fetch;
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
        console.error(`phone lines: ignoring unreadable ${this.#file}: ${error instanceof Error ? error.message : "unable to read"}`);
      }
    }
  }

  /** What the app may see: never the token. */
  view(): { connected: boolean; account: string | null; lines: PhoneLine[] } {
    const sid = this.#state.account?.sid;
    return { connected: Boolean(sid), account: sid ? `${sid.slice(0, 6)}…${sid.slice(-4)}` : null, lines: this.#state.lines.map((line) => ({ ...line })) };
  }

  linesOf(botId: string): PhoneLine[] {
    return this.#state.lines.filter((line) => line.botId === botId);
  }

  #save(): void {
    if (this.#unreadable) throw new PhoneLineError("The saved phone lines could not be read. Repair phone-lines.json and restart Unelora before changing them.", 503);
    this.#state.threads = [...this.#threads];
    mkdirSync(dirname(this.#file), { recursive: true });
    writeFileAtomic(this.#file, JSON.stringify(this.#state, null, 2), { mode: 0o600 });
  }

  async #twilio(path: string, init: { method?: "GET" | "POST"; form?: Record<string, string> } = {}, account = this.#state.account): Promise<Record<string, unknown>> {
    if (!account) throw new PhoneLineError("Connect a Twilio account first.", 409);
    const response = await this.#fetch(`${TWILIO_API}/Accounts/${account.sid}${path}`, {
      method: init.method ?? "GET", redirect: "error", signal: AbortSignal.timeout(20_000),
      headers: { authorization: `Basic ${Buffer.from(`${account.sid}:${account.token}`).toString("base64")}`, ...(init.form ? { "content-type": "application/x-www-form-urlencoded" } : {}) },
      ...(init.form ? { body: new URLSearchParams(init.form) } : {}),
    });
    if (response.status === 401) throw new PhoneLineError("Twilio refused the account SID or auth token.", 400);
    if (!response.ok) throw new PhoneLineError(`Twilio answered HTTP ${response.status}.`, 502);
    return (await response.json().catch(() => ({}))) as Record<string, unknown>;
  }

  async connect(input: unknown): Promise<void> {
    const parsed = z.object({ sid: z.string().trim().regex(SID, "the account SID starts with AC"), token: z.string().trim().regex(TOKEN, "paste the account's auth token") }).strict().safeParse(input);
    if (!parsed.success) throw new PhoneLineError(parsed.error.issues[0]?.message ?? "invalid account", 400);
    await this.#twilio(".json", {}, parsed.data);
    this.#state.account = parsed.data;
    this.#save();
  }

  async disconnect(): Promise<void> {
    for (const line of this.#state.lines) await this.#unhook(line).catch(() => {});
    delete this.#state.account;
    this.#state.lines = [];
    this.#threads.clear();
    this.#save();
  }

  async numbers(): Promise<Array<{ sid: string; number: string; name: string; botId: string | null }>> {
    const body = await this.#twilio("/IncomingPhoneNumbers.json?PageSize=200");
    const list = z.array(z.object({ sid: z.string().regex(NUMBER_SID), phone_number: z.string().regex(E164), friendly_name: z.string().optional() }).passthrough())
      .catch([]).parse(body.incoming_phone_numbers);
    return list.map((one) => ({ sid: one.sid, number: one.phone_number, name: one.friendly_name ?? one.phone_number,
      botId: this.#state.lines.find((line) => line.numberSid === one.sid)?.botId ?? null }));
  }

  /** Gives the number to this bot, and points the number's messages and calls at this server. */
  async assign(botId: string, input: unknown): Promise<PhoneLine> {
    if (!this.#o.botExists(botId)) throw new PhoneLineError("no such bot", 404);
    const parsed = lineInputSchema.safeParse(input);
    if (!parsed.success) throw new PhoneLineError(parsed.error.issues[0]?.message ?? "invalid line", 400);
    const base = this.#o.hooksBaseUrl().replace(/\/+$/, "");
    if (!base.startsWith("https://")) throw new PhoneLineError("Twilio can only reach this server at a public https address: set the server's public address first.", 409);
    const found = (await this.numbers()).find((one) => one.sid === parsed.data.numberSid);
    if (!found) throw new PhoneLineError("that number isn't in this Twilio account", 404);
    await this.#twilio(`/IncomingPhoneNumbers/${found.sid}.json`, { method: "POST", form: {
      SmsUrl: `${base}/hooks/twilio/sms`, SmsMethod: "POST", VoiceUrl: `${base}/hooks/twilio/voice`, VoiceMethod: "POST",
    } });
    const line: PhoneLine = { number: found.number, numberSid: found.sid, botId, allowFrom: parsed.data.allowFrom, language: parsed.data.language, greeting: parsed.data.greeting };
    this.#state.lines = [...this.#state.lines.filter((one) => one.numberSid !== found.sid), line];
    this.#save();
    return line;
  }

  async #unhook(line: PhoneLine): Promise<void> {
    await this.#twilio(`/IncomingPhoneNumbers/${line.numberSid}.json`, { method: "POST", form: { SmsUrl: "", VoiceUrl: "" } });
  }

  /** Takes the number from its bot; Twilio stops sending its messages and calls here. */
  async release(numberSid: string): Promise<boolean> {
    const line = this.#state.lines.find((one) => one.numberSid === numberSid);
    if (!line) return false;
    await this.#unhook(line).catch((error: unknown) => this.#log(`phone lines: could not unhook ${masked(line.number)}: ${error instanceof Error ? error.message : "error"}`));
    this.#state.lines = this.#state.lines.filter((one) => one !== line);
    for (const key of this.#threads.keys()) if (key.startsWith(`${line.number}|`)) this.#threads.delete(key);
    this.#save();
    return true;
  }

  /** A deleted bot's numbers go with it. */
  async removeForBot(botId: string): Promise<void> {
    for (const line of this.linesOf(botId)) await this.release(line.numberSid);
  }

  #allowed(line: PhoneLine, from: string): boolean {
    const number = numberOf(from);
    return E164.test(number) && number !== line.number && (line.allowFrom === "anyone" || line.allowFrom.includes(number));
  }

  /** Each caller may reach a line this many times an hour: every message and minute is paid for. */
  #withinLimit(line: PhoneLine, from: string): boolean {
    const key = `${line.number}|${numberOf(from)}`;
    const since = this.#now() - HOUR_MS;
    const times = (this.#counts.get(key) ?? []).filter((at) => at > since);
    const ok = times.length < PHONE_PER_HOUR;
    if (ok) times.push(this.#now());
    this.#counts.set(key, times);
    if (this.#counts.size > SEEN_MAX) this.#counts.delete(this.#counts.keys().next().value!);
    return ok;
  }

  async #ask(line: PhoneLine, from: string, text: string): Promise<{ thread?: string; reply?: string; waiting?: "working" | "needs_approval"; failed?: string }> {
    const key = `${line.number}|${numberOf(from)}`;
    let thread = this.#threads.get(key);
    let answer = await this.#o.bots.ask(line.botId, text, thread);
    if (answer.status === 404 && thread) {
      thread = undefined;
      answer = await this.#o.bots.ask(line.botId, text);
    }
    const body = answer.body;
    if ("error" in body) return { failed: body.error };
    if (body.thread !== thread) {
      this.#threads.delete(key);
      this.#threads.set(key, body.thread);
      while (this.#threads.size > THREADS_MAX) this.#threads.delete(this.#threads.keys().next().value!);
      try { this.#save(); } catch { /* the thread is kept in memory; a later save writes it */ }
    }
    if ("reply" in body) return { thread: body.thread, reply: body.reply };
    return { thread: body.thread, waiting: body.status };
  }

  async #sendSms(from: string, to: string, body: string): Promise<void> {
    await this.#twilio("/Messages.json", { method: "POST", form: { From: from, To: to, Body: body } });
  }

  #sms(line: PhoneLine, fields: URLSearchParams): Promise<void> {
    const sid = fields.get("MessageSid") ?? "";
    const from = fields.get("From") ?? "";
    const to = fields.get("To") ?? "";
    const text = (fields.get("Body") ?? "").trim();
    if (!sid || this.#seen.has(sid)) return Promise.resolve();
    this.#seen.add(sid);
    if (this.#seen.size > SEEN_MAX) this.#seen.delete(this.#seen.values().next().value!);
    if (!text || !this.#allowed(line, from)) return Promise.resolve();
    if (!this.#withinLimit(line, from)) {
      this.#log(`phone lines: too many messages from ${masked(from)} this hour`);
      return Promise.resolve();
    }
    const say = phrasesFor(line.language);
    const key = `${line.number}|${numberOf(from)}`;
    const run = (this.#queues.get(key) ?? Promise.resolve()).then(async () => {
      const asked = await this.#ask(line, from, text);
      let reply = asked.reply ?? (asked.failed ? say.busy : undefined);
      const until = this.#now() + SMS_GIVE_UP_MS;
      while (reply === undefined && asked.thread && asked.waiting === "working" && this.#now() < until) {
        await new Promise((resolve) => setTimeout(resolve, this.#o.readEveryMs ?? SMS_READ_MS));
        const state = this.#o.bots.read(line.botId, asked.thread);
        if (!state) break;
        if ("reply" in state) reply = state.reply;
        else if (state.status === "needs_approval") break;
      }
      for (const part of smsParts(reply || say.check)) await this.#sendSms(to, from, part);
    }).catch((error: unknown) => this.#log(`phone lines: ${error instanceof Error ? error.message : String(error)}`));
    this.#queues.set(key, run);
    void run.finally(() => { if (this.#queues.get(key) === run) this.#queues.delete(key); });
    return run;
  }

  #gather(line: PhoneLine, say: string): string {
    const words = phrasesFor(line.language);
    return `<Gather input="speech" action="/hooks/twilio/voice/heard" method="POST" language="${line.language}" speechTimeout="auto"><Say language="${line.language}">${xml(say)}</Say></Gather>`
      + `<Say language="${line.language}">${xml(words.bye)}</Say><Hangup/>`;
  }

  #voice(line: PhoneLine, path: string, fields: URLSearchParams): string {
    const callSid = fields.get("CallSid") ?? "";
    const from = fields.get("From") ?? "";
    const words = phrasesFor(line.language);
    const end = (text: string) => `<Response><Say language="${line.language}">${xml(text)}</Say><Hangup/></Response>`;
    if (!CALL_SID.test(callSid) || !this.#allowed(line, from)) return "<Response><Reject/></Response>";
    if (path === "/hooks/twilio/voice") {
      if (!this.#withinLimit(line, from)) return "<Response><Reject/></Response>";
      return `<Response>${this.#gather(line, line.greeting || words.greeting)}</Response>`;
    }
    if (path === "/hooks/twilio/voice/heard") {
      const heard = (fields.get("SpeechResult") ?? "").trim();
      if (!heard) return `<Response>${this.#gather(line, words.again)}</Response>`;
      if (!this.#withinLimit(line, from)) return end(words.later);
      const call: Call = { botId: line.botId, done: null, rounds: 0 };
      this.#calls.set(callSid, call);
      if (this.#calls.size > SEEN_MAX) this.#calls.delete(this.#calls.keys().next().value!);
      void this.#ask(line, from, heard).then((asked) => {
        call.thread = asked.thread;
        if (asked.reply !== undefined) call.done = asked.reply;
        else if (asked.failed) call.done = words.busy;
        else if (asked.waiting === "needs_approval") call.done = words.check;
      }, (error: unknown) => {
        call.done = words.busy;
        this.#log(`phone lines: ${error instanceof Error ? error.message : String(error)}`);
      });
      return `<Response><Pause length="1"/><Redirect method="POST">/hooks/twilio/voice/wait</Redirect></Response>`;
    }
    const call = this.#calls.get(callSid);
    if (!call) return `<Response>${this.#gather(line, words.more)}</Response>`;
    if (call.done === null && call.thread) {
      const state = this.#o.bots.read(call.botId, call.thread);
      if (state && "reply" in state) call.done = state.reply;
      else if (state?.status === "needs_approval") call.done = words.check;
    }
    if (call.done !== null) {
      this.#calls.delete(callSid);
      return `<Response>${this.#gather(line, spoken(call.done, words.none))}</Response>`;
    }
    call.rounds += 1;
    if (call.rounds > WAIT_ROUNDS) {
      this.#calls.delete(callSid);
      return end(words.slow);
    }
    return `<Response><Pause length="2"/><Redirect method="POST">/hooks/twilio/voice/wait</Redirect></Response>`;
  }

  /** Twilio's webhooks on the webhook receiver. True when the request was one of them, answered here. */
  async door(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    const path = url.pathname as (typeof PATHS)[number];
    if (!PATHS.includes(path)) return false;
    const answer = (status: number, body?: string) => {
      if (body === undefined) res.writeHead(status).end();
      else res.writeHead(status, { "content-type": "text/xml; charset=utf-8" }).end(`<?xml version="1.0" encoding="UTF-8"?>${body}`);
      return true;
    };
    const account = this.#state.account;
    if (req.method !== "POST" || !account) return answer(404);
    if (!/^application\/x-www-form-urlencoded\b/i.test(String(req.headers["content-type"] ?? ""))) return answer(415);
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > BODY_MAX) return answer(413);
      chunks.push(chunk);
    }
    const fields = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
    const signed = `${this.#o.hooksBaseUrl().replace(/\/+$/, "")}${path}${url.search}`;
    if (!signatureValid(account.token, signed, fields, req.headers["x-twilio-signature"] as string | undefined)) return answer(403);
    if (fields.get("AccountSid") !== account.sid) return answer(403);
    const line = this.#state.lines.find((one) => one.number === numberOf(fields.get("To") ?? ""));
    if (!line || !this.#o.botExists(line.botId)) return answer(200, path === "/hooks/twilio/sms" ? "<Response/>" : "<Response><Reject/></Response>");
    if (path === "/hooks/twilio/sms") {
      void this.#sms(line, fields);
      return answer(200, "<Response/>");
    }
    return answer(200, this.#voice(line, path, fields));
  }

  /** For tests: the work an SMS started. */
  settled(): Promise<void> {
    return Promise.all(this.#queues.values()).then(() => {});
  }
}
