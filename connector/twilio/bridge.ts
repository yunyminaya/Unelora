import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { BotConversations } from "../bot-conversations.ts";

const BODY_MAX = 64 * 1024;
const MESSAGE_MAX = 4_000;
const SMS_PART = 1_500;
const SPOKEN_MAX = 1_500;
const SEEN_MAX = 5_000;
const WAIT_ROUNDS = 25;
const HOUR_MS = 60 * 60_000;
const PIN_TRIES_PER_HOUR = 3;

export interface TwilioConfig {
  accountSid: string;
  authToken: string;
  /** The https address Twilio is configured to call; signatures are checked against it, never against a request's Host. */
  publicUrl: string;
  /** E.164 numbers that may reach the bot, or null when anyone may (TWILIO_ALLOWED_FROM=*). */
  allowedFrom: string[] | null;
  perHour: number;
  /** Digits a caller keys to join their number's conversation, or null: caller ID can be forged, so without the PIN every
   * call is a conversation of its own (TWILIO_CALL_PIN). */
  callPin: string | null;
  language: string;
  greeting: string;
  botUrl: string;
  botKey: string;
  stateFile: string;
  port: number;
}

export function readConfig(env: NodeJS.ProcessEnv): TwilioConfig {
  const need = (name: string, shape: RegExp, hint: string) => {
    const value = env[name]?.trim() ?? "";
    if (!shape.test(value)) throw new Error(`${name} must be ${hint}.`);
    return value;
  };
  const botUrl = new URL(need("UNELORA_BOT_URL", /\/hooks\/api\/bots\/[\w-]{1,128}\/messages$/, "the bot's Bot API address"));
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(botUrl.hostname);
  if (botUrl.username || botUrl.password || (botUrl.protocol !== "https:" && !(botUrl.protocol === "http:" && loopback))) throw new Error("UNELORA_BOT_URL must use HTTPS, or HTTP on this computer.");
  const publicUrl = new URL(need("TWILIO_PUBLIC_URL", /^https:\/\/\S+$/, "the bridge's public https address"));
  if (publicUrl.username || publicUrl.password || publicUrl.search || publicUrl.hash) throw new Error("TWILIO_PUBLIC_URL must be a plain https address.");
  const allowed = need("TWILIO_ALLOWED_FROM", /^(\*|\+\d{6,15}(\s*,\s*\+\d{6,15})*)$/, "* for anyone, or the phone numbers that may reach the bot (+15551234567), separated by commas");
  const port = Number(env.TWILIO_PORT ?? "3979");
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("TWILIO_PORT must be a port number.");
  const perHour = Number(env.TWILIO_MAX_PER_HOUR ?? "30");
  if (!Number.isInteger(perHour) || perHour < 1 || perHour > 1_000) throw new Error("TWILIO_MAX_PER_HOUR must be a whole number from 1 to 1000.");
  const callPin = env.TWILIO_CALL_PIN?.trim() || null;
  if (callPin !== null && !/^\d{6,12}$/.test(callPin)) throw new Error("TWILIO_CALL_PIN must be 6 to 12 digits.");
  return {
    accountSid: need("TWILIO_ACCOUNT_SID", /^AC[0-9a-f]{32}$/, "the account SID (AC…)"),
    authToken: need("TWILIO_AUTH_TOKEN", /^[0-9a-f]{32}$/, "the account's auth token"),
    publicUrl: publicUrl.href.replace(/\/+$/, ""),
    allowedFrom: allowed === "*" ? null : allowed.split(/\s*,\s*/),
    perHour,
    callPin,
    language: need("TWILIO_LANGUAGE", /^[a-z]{2}-[A-Z]{2}$/, "a language such as es-US or en-US"),
    greeting: (env.TWILIO_GREETING?.trim() || phrasesFor(env.TWILIO_LANGUAGE?.trim() ?? "").greeting).slice(0, 300),
    botUrl: botUrl.href,
    botKey: need("UNELORA_BOT_KEY", /^\S{16,}$/, "the bot's Bot API key"),
    stateFile: need("UNELORA_TWILIO_STATE", /^\/.+/, "an absolute file path"),
    port,
  };
}

/** Twilio's request signature: HMAC-SHA1 of the full URL followed by each POST field's name and value, sorted by name. */
export function twilioSignature(authToken: string, url: string, fields: URLSearchParams): string {
  const names = [...new Set(fields.keys())].sort();
  let data = url;
  for (const name of names) for (const value of fields.getAll(name)) data += name + value;
  return createHmac("sha1", authToken).update(data, "utf8").digest("base64");
}

export function signatureValid(authToken: string, url: string, fields: URLSearchParams, given: string | undefined): boolean {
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
  en: { busy: "Sorry, I can't answer right now. Please try again in a moment.", bye: "Goodbye.", again: "Sorry, I didn't catch that.", later: "Please call again later.", more: "How else can I help?", slow: "Sorry, this is taking too long. I'll be here if you call again.", none: "I have no answer for that.", greeting: "Hello, how can I help you?", pin: "If you have a PIN, enter it now.", wrongPin: "That PIN is not right." },
  es: { busy: "Lo siento, ahora no puedo responder. Inténtalo de nuevo en un momento.", bye: "Adiós.", again: "Perdona, no te entendí.", later: "Por favor, llama más tarde.", more: "¿En qué más te puedo ayudar?", slow: "Lo siento, está tardando demasiado. Llámame de nuevo cuando quieras.", none: "No tengo una respuesta para eso.", greeting: "Hola, ¿en qué te puedo ayudar?", pin: "Si tienes un PIN, márcalo ahora.", wrongPin: "Ese PIN no es correcto." },
};
type Phrases = (typeof PHRASES)["en"];
export function phrasesFor(language: string): Phrases {
  return language.startsWith("es-") ? PHRASES.es : PHRASES.en;
}

/** A phone number with any channel prefix (whatsapp:) removed, for the allow-list and the conversation. */
export function numberOf(address: string): string {
  return address.replace(/^whatsapp:/, "");
}

/** Shown in logs instead of a customer's number. */
export function masked(address: string): string {
  const number = numberOf(address);
  return `${address.startsWith("whatsapp:") ? "whatsapp:" : ""}…${number.slice(-4)}`;
}

export function smsParts(reply: string): string[] {
  const text = reply.trim() || "(no reply)";
  const parts: string[] = [];
  for (let at = 0; at < text.length && parts.length < 5; at += SMS_PART) parts.push(text.slice(at, at + SMS_PART));
  return parts;
}

function spoken(reply: string, none: string): string {
  return reply.replace(/```[\s\S]*?```/g, " ").replace(/[*_`#>]/g, "").replace(/\s+/g, " ").trim().slice(0, SPOKEN_MAX) || none;
}

type Call = { reply: Promise<string>; done: string | null; rounds: number };

export class TwilioBridge {
  readonly #config: TwilioConfig;
  readonly #fetch: typeof fetch;
  readonly #log: (line: string) => void;
  readonly #conversations: BotConversations;
  readonly #seen = new Set<string>();
  readonly #queues = new Map<string, Promise<void>>();
  readonly #calls = new Map<string, Call>();
  readonly #counts = new Map<string, number[]>();
  readonly #pinMisses = new Map<string, number[]>();
  readonly #verified = new Set<string>();
  readonly #now: () => number;
  readonly #say: Phrases;

  constructor(config: TwilioConfig, { fetchImpl = fetch, log = console.log, readEveryMs, now = Date.now }: { fetchImpl?: typeof fetch; log?: (line: string) => void; readEveryMs?: number; now?: () => number } = {}) {
    this.#config = config;
    this.#fetch = fetchImpl;
    this.#log = log;
    this.#now = now;
    this.#say = phrasesFor(config.language);
    this.#conversations = new BotConversations(config, { fetchImpl, log, readEveryMs });
  }

  #allowed(from: string): boolean {
    const number = numberOf(from);
    if (!/^\+\d{6,15}$/.test(number)) return false;
    return this.#config.allowedFrom === null || this.#config.allowedFrom.includes(number);
  }

  /** Each number may reach the bot this many times an hour: every message is paid for, by the business. */
  #withinLimit(from: string): boolean {
    return this.#countWithin(this.#counts, numberOf(from), this.#config.perHour);
  }

  #countWithin(counts: Map<string, number[]>, number: string, most: number): boolean {
    const since = this.#now() - HOUR_MS;
    const times = (counts.get(number) ?? []).filter((at) => at > since);
    if (times.length >= most) {
      counts.set(number, times);
      return false;
    }
    times.push(this.#now());
    counts.set(number, times);
    if (counts.size > SEEN_MAX) counts.delete(counts.keys().next().value!);
    return true;
  }

  /** Whether the keyed digits are the PIN; a number gets a few tries an hour, so a forged caller ID cannot guess it. */
  #pinRight(from: string, digits: string): boolean {
    const pin = this.#config.callPin;
    if (!pin || !digits) return false;
    const number = numberOf(from);
    const since = this.#now() - HOUR_MS;
    if ((this.#pinMisses.get(number) ?? []).filter((at) => at > since).length >= PIN_TRIES_PER_HOUR) return false;
    const right = digits.length === pin.length && timingSafeEqual(Buffer.from(digits), Buffer.from(pin));
    if (!right) this.#countWithin(this.#pinMisses, number, PIN_TRIES_PER_HOUR);
    return right;
  }

  /** A call joins its number's conversation only once its caller keyed the PIN; any other call is a conversation of its own. */
  #callKey(callSid: string, from: string): string {
    return this.#verified.has(callSid) ? `tel:${numberOf(from)}` : `call:${callSid}`;
  }

  async #ask(key: string, text: string): Promise<string> {
    try {
      return await this.#conversations.ask(key, text.slice(0, MESSAGE_MAX));
    } catch (error) {
      this.#log(`bot unreachable: ${error instanceof Error ? error.name : "error"}`);
      return this.#say.busy;
    }
  }

  async #send(from: string, to: string, body: string): Promise<void> {
    const auth = Buffer.from(`${this.#config.accountSid}:${this.#config.authToken}`).toString("base64");
    const response = await this.#fetch(`https://api.twilio.com/2010-04-01/Accounts/${this.#config.accountSid}/Messages.json`, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(30_000),
      headers: { authorization: `Basic ${auth}`, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ From: from, To: to, Body: body }),
    });
    if (!response.ok) throw new Error(`Twilio refused the reply to ${masked(to)} (HTTP ${response.status}).`);
  }

  /** One SMS or WhatsApp message, already checked: the reply goes out on its own, messages of one number in order. */
  message(fields: URLSearchParams): Promise<void> {
    const sid = fields.get("MessageSid") ?? "";
    const from = fields.get("From") ?? "";
    const to = fields.get("To") ?? "";
    const text = (fields.get("Body") ?? "").trim();
    if (!sid || this.#seen.has(sid)) return Promise.resolve();
    this.#seen.add(sid);
    if (this.#seen.size > SEEN_MAX) this.#seen.delete(this.#seen.values().next().value!);
    if (!text || !to || !this.#allowed(from) || numberOf(from) === numberOf(to)) return Promise.resolve();
    if (!this.#withinLimit(from)) {
      this.#log(`too many messages from ${masked(from)} this hour`);
      return Promise.resolve();
    }
    const key = numberOf(from);
    const run = (this.#queues.get(key) ?? Promise.resolve()).then(async () => {
      const reply = await this.#ask(`tel:${numberOf(from)}`, text);
      for (const part of smsParts(reply)) await this.#send(to, from, part);
    }).catch((error: unknown) => this.#log(error instanceof Error ? error.message : String(error)));
    this.#queues.set(key, run);
    void run.finally(() => { if (this.#queues.get(key) === run) this.#queues.delete(key); });
    return run;
  }

  #gather(say: string): string {
    const { language } = this.#config;
    return `<Gather input="speech" action="/voice/heard" method="POST" language="${language}" speechTimeout="auto"><Say language="${language}">${xml(say)}</Say></Gather>`
      + `<Say language="${language}">${xml(this.#say.bye)}</Say><Hangup/>`;
  }

  /** The TwiML for one voice webhook, already checked. */
  voice(path: string, fields: URLSearchParams): string {
    const callSid = fields.get("CallSid") ?? "";
    const from = fields.get("From") ?? "";
    const { language } = this.#config;
    if (!/^CA[0-9a-f]{32}$/.test(callSid) || !this.#allowed(from)) return "<Response><Reject/></Response>";
    if (path === "/voice") {
      if (!this.#withinLimit(from)) return "<Response><Reject/></Response>";
      if (!this.#config.callPin) return `<Response>${this.#gather(this.#config.greeting)}</Response>`;
      return `<Response><Gather input="dtmf" action="/voice/pin" method="POST" numDigits="${this.#config.callPin.length}" timeout="6"><Say language="${language}">${xml(this.#say.pin)}</Say></Gather>`
        + `<Redirect method="POST">/voice/pin</Redirect></Response>`;
    }
    if (path === "/voice/pin") {
      const digits = (fields.get("Digits") ?? "").trim();
      if (this.#pinRight(from, digits)) {
        this.#verified.add(callSid);
        if (this.#verified.size > SEEN_MAX) this.#verified.delete(this.#verified.values().next().value!);
      }
      const wrong = this.#config.callPin && digits && !this.#verified.has(callSid) ? `<Say language="${language}">${xml(this.#say.wrongPin)}</Say>` : "";
      return `<Response>${wrong}${this.#gather(this.#config.greeting)}</Response>`;
    }
    if (path === "/voice/heard") {
      const heard = (fields.get("SpeechResult") ?? "").trim();
      if (!heard) return `<Response>${this.#gather(this.#say.again)}</Response>`;
      if (!this.#withinLimit(from)) return `<Response><Say language="${language}">${xml(this.#say.later)}</Say><Hangup/></Response>`;
      const call: Call = { reply: this.#ask(this.#callKey(callSid, from), heard), done: null, rounds: 0 };
      void call.reply.then((reply) => { call.done = reply; });
      this.#calls.set(callSid, call);
      if (this.#calls.size > SEEN_MAX) this.#calls.delete(this.#calls.keys().next().value!);
      return `<Response><Pause length="1"/><Redirect method="POST">/voice/wait</Redirect></Response>`;
    }
    const call = this.#calls.get(callSid);
    if (!call) return `<Response>${this.#gather(this.#say.more)}</Response>`;
    if (call.done !== null) {
      this.#calls.delete(callSid);
      return `<Response>${this.#gather(spoken(call.done, this.#say.none))}</Response>`;
    }
    call.rounds += 1;
    if (call.rounds > WAIT_ROUNDS) {
      this.#calls.delete(callSid);
      return `<Response><Say language="${language}">${xml(this.#say.slow)}</Say><Hangup/></Response>`;
    }
    return `<Response><Pause length="2"/><Redirect method="POST">/voice/wait</Redirect></Response>`;
  }

  /** The answer to one HTTP request from Twilio. */
  async receive(req: IncomingMessage): Promise<{ status: number; body?: string; work?: Promise<void> }> {
    const url = new URL(req.url ?? "/", "http://bridge");
    const path = url.pathname;
    if (req.method !== "POST" || !["/sms", "/voice", "/voice/pin", "/voice/heard", "/voice/wait"].includes(path)) return { status: 404 };
    if (!/^application\/x-www-form-urlencoded\b/i.test(String(req.headers["content-type"] ?? ""))) return { status: 415 };
    let raw = "";
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > BODY_MAX) return { status: 413 };
    }
    const fields = new URLSearchParams(raw);
    const signed = `${this.#config.publicUrl}${path}${url.search}`;
    if (!signatureValid(this.#config.authToken, signed, fields, req.headers["x-twilio-signature"] as string | undefined)) return { status: 403 };
    if (fields.get("AccountSid") !== this.#config.accountSid) return { status: 403 };
    if (path === "/sms") return { status: 200, body: "<Response/>", work: this.message(fields) };
    return { status: 200, body: this.voice(path, fields) };
  }

  listen(): Server {
    const server = createServer((req, res) => {
      this.receive(req).then(({ status, body }) => {
        if (body === undefined) res.writeHead(status).end();
        else res.writeHead(status, { "content-type": "text/xml; charset=utf-8" }).end(`<?xml version="1.0" encoding="UTF-8"?>${body}`);
      }, () => { res.writeHead(500).end(); });
    });
    server.listen(this.#config.port);
    return server;
  }
}

if (import.meta.main) {
  try {
    const config = readConfig(process.env);
    const server = new TwilioBridge(config).listen();
    for (const name of ["SIGINT", "SIGTERM"] as const) process.once(name, () => server.close());
    console.log(`Twilio bridge listening on port ${config.port}`);
  } catch (error) { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; }
}
