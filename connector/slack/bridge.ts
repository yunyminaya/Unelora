import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const MESSAGE_MAX = 20_000;
/** Slack cuts chat.postMessage text past 40,000 characters and advises 4,000. */
const REPLY_MAX = 3_900;
const THREADS_MAX = 2_000;
const SEEN_MAX = 2_000;
const READ_EVERY_MS = 7_000;
const READ_FOR_MS = 30 * 60_000;

export interface BridgeConfig {
  appToken: string;
  botToken: string;
  /** `https://…/hooks/api/bots/<id>/messages`, as Bot settings → Bot API shows it. */
  botUrl: string;
  botKey: string;
  /** Slack member ids that may write to the bot. Empty: nobody. */
  users: readonly string[];
  stateFile: string;
  slackApi?: string;
}

export interface SlackEvent { type?: string; subtype?: string; bot_id?: string; user?: string; channel?: string; channel_type?: string; text?: string; ts?: string; thread_ts?: string }
export interface Envelope { type?: string; envelope_id?: string; retry_attempt?: number; payload?: { event_id?: string; event?: SlackEvent } }

export function readConfig(env: NodeJS.ProcessEnv): BridgeConfig {
  const need = (name: string, shape: RegExp, hint: string) => {
    const value = env[name]?.trim() ?? "";
    if (!shape.test(value)) throw new Error(`${name} must be ${hint}.`);
    return value;
  };
  const botUrl = new URL(need("UNELORA_BOT_URL", /\/hooks\/api\/bots\/[\w-]{1,128}\/messages$/, "the bot's Bot API address"));
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(botUrl.hostname);
  if (botUrl.username || botUrl.password || (botUrl.protocol !== "https:" && !(botUrl.protocol === "http:" && loopback))) throw new Error("UNELORA_BOT_URL must use HTTPS, or HTTP on this computer.");
  const users = need("SLACK_ALLOWED_USERS", /^[UW][A-Z0-9]+(\s*,\s*[UW][A-Z0-9]+)*$/, "the Slack member ids that may write to the bot, separated by commas").split(/\s*,\s*/);
  return {
    appToken: need("SLACK_APP_TOKEN", /^xapp-/, "a Slack app-level token (xapp-…)"),
    botToken: need("SLACK_BOT_TOKEN", /^xoxb-/, "a Slack bot token (xoxb-…)"),
    botUrl: botUrl.href,
    botKey: need("UNELORA_BOT_KEY", /^\S{16,}$/, "the bot's Bot API key"),
    users,
    stateFile: need("UNELORA_SLACK_STATE", /^\/.+/, "an absolute file path"),
  };
}

/** What a person asked the bot, or null when the event is not a message for it. */
export function askedOf(event: SlackEvent | undefined, users: readonly string[]): { channel: string; thread: string; text: string; user: string } | null {
  if (!event?.user || !event.channel || !event.ts || event.bot_id || event.subtype || !users.includes(event.user)) return null;
  const direct = event.type === "message" && event.channel_type === "im";
  if (!direct && event.type !== "app_mention") return null;
  const text = (event.text ?? "").replace(/^\s*<@[UW][A-Z0-9]+>\s*/, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").trim().slice(0, MESSAGE_MAX);
  return text ? { channel: event.channel, thread: event.thread_ts ?? event.ts, text, user: event.user } : null;
}

/** Slack reads <!channel>, <@user> and links out of raw angle brackets: escaped, a reply can notify nobody. */
export function slackText(reply: string): string {
  const escaped = reply.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return escaped.length <= REPLY_MAX ? escaped : `${escaped.slice(0, REPLY_MAX).replace(/&[a-z]{0,3}$/, "")}…`;
}

type BotAnswer = { reply?: string; thread?: string; status?: string };

export class SlackBridge {
  readonly #config: BridgeConfig;
  readonly #fetch: typeof fetch;
  readonly #log: (line: string) => void;
  readonly #readEveryMs: number;
  readonly #threads: Map<string, string>;
  readonly #seen = new Set<string>();
  readonly #queues = new Map<string, Promise<void>>();

  constructor(config: BridgeConfig, { fetchImpl = fetch, log = console.log, readEveryMs = READ_EVERY_MS }: { fetchImpl?: typeof fetch; log?: (line: string) => void; readEveryMs?: number } = {}) {
    this.#config = config;
    this.#fetch = fetchImpl;
    this.#log = log;
    this.#readEveryMs = readEveryMs;
    this.#threads = new Map(this.#load());
  }

  #load(): Array<[string, string]> {
    try {
      const value: unknown = JSON.parse(readFileSync(this.#config.stateFile, "utf8"));
      return Array.isArray(value) ? value.filter((row): row is [string, string] => Array.isArray(row) && row.length === 2 && row.every((part) => typeof part === "string")) : [];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }

  #remember(key: string, thread: string): void {
    if (this.#threads.get(key) === thread) return;
    this.#threads.delete(key);
    this.#threads.set(key, thread);
    for (const oldest of this.#threads.keys()) {
      if (this.#threads.size <= THREADS_MAX) break;
      this.#threads.delete(oldest);
    }
    mkdirSync(dirname(this.#config.stateFile), { recursive: true });
    const temporary = `${this.#config.stateFile}.tmp`;
    writeFileSync(temporary, JSON.stringify([...this.#threads]), { mode: 0o600 });
    renameSync(temporary, this.#config.stateFile);
  }

  async slack(method: string, token: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
    for (let attempt = 0; ; attempt++) {
      const response = await this.#fetch(`${this.#config.slackApi ?? "https://slack.com/api"}/${method}`, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(30_000),
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json; charset=utf-8" }, body: JSON.stringify(body),
      });
      if (response.status === 429 && attempt < 3) {
        await delay(Math.min(Math.max(Number(response.headers.get("retry-after")) || 1, 1), 60) * 1_000);
        continue;
      }
      const answer = await response.json() as Record<string, unknown>;
      if (answer.ok !== true) throw new Error(`Slack ${method}: ${String(answer.error ?? response.status)}`);
      return answer;
    }
  }

  async #bot(init: { method: "GET" | "POST"; query?: string; body?: unknown }): Promise<{ status: number; answer: BotAnswer }> {
    const response = await this.#fetch(`${this.#config.botUrl}${init.query ?? ""}`, {
      method: init.method, redirect: "error", signal: AbortSignal.timeout(90_000),
      headers: { authorization: `Bearer ${this.#config.botKey}`, ...(init.body ? { "content-type": "application/json" } : {}) },
      ...(init.body ? { body: JSON.stringify(init.body) } : {}),
    });
    return { status: response.status, answer: await response.json().catch(() => ({})) as BotAnswer };
  }

  async #ask(key: string, message: string): Promise<string> {
    const known = this.#threads.get(key);
    let asked = await this.#bot({ method: "POST", body: { message, ...(known ? { thread: known } : {}) } });
    if (known && asked.status === 404) {
      this.#threads.delete(key);
      asked = await this.#bot({ method: "POST", body: { message } });
    }
    const thread = asked.answer.thread;
    if (thread) this.#remember(key, thread);
    const until = Date.now() + READ_FOR_MS;
    let { status, answer } = asked;
    while (status === 202 && answer.status === "working" && thread && Date.now() < until) {
      await delay(this.#readEveryMs);
      const read = await this.#bot({ method: "GET", query: `?thread=${encodeURIComponent(thread)}` });
      if (read.status === 429) continue;
      ({ status, answer } = read);
    }
    if (status === 200) return answer.reply?.trim() || "I have no written answer for this. Open the conversation in Unelora to see what happened.";
    if (status === 202) return answer.status === "needs_approval" ? "I need an approval before I go on. Open this conversation in Unelora to answer it." : "I'm still working on this. Open the conversation in Unelora to see it.";
    if (status === 409 || status === 429) return "I'm busy right now. Try again in a moment.";
    this.#log(`bot answered ${status}`);
    return "I couldn't answer. Open Unelora to see why.";
  }

  /** Messages of one Slack thread are answered in order. */
  handle(envelope: Envelope): Promise<void> {
    const { event_id: id, event } = envelope.payload ?? {};
    if (id) {
      if (this.#seen.has(id)) return Promise.resolve();
      this.#seen.add(id);
      if (this.#seen.size > SEEN_MAX) this.#seen.delete(this.#seen.values().next().value!);
    }
    const asked = askedOf(event, this.#config.users);
    if (!asked) return Promise.resolve();
    // A direct message's thread is one person's; in a channel each person keeps their own conversation with the bot.
    const key = `${asked.channel}:${asked.thread}:${asked.user}`;
    const run = (this.#queues.get(key) ?? Promise.resolve()).then(async () => {
      let reply: string;
      try { reply = await this.#ask(key, asked.text); }
      catch (error) {
        this.#log(`bot unreachable: ${error instanceof Error ? error.name : "error"}`);
        reply = "I couldn't reach Unelora. Try again in a moment.";
      }
      await this.slack("chat.postMessage", this.#config.botToken, { channel: asked.channel, thread_ts: asked.thread, text: slackText(reply), unfurl_links: false, unfurl_media: false });
    }).catch((error: unknown) => this.#log(error instanceof Error ? error.message : String(error)));
    this.#queues.set(key, run);
    void run.finally(() => { if (this.#queues.get(key) === run) this.#queues.delete(key); });
    return run;
  }

  /** One Socket Mode connection, until Slack or the network closes it. */
  async connect(signal?: AbortSignal): Promise<void> {
    const opened = await this.slack("apps.connections.open", this.#config.appToken, {});
    const url = new URL(String(opened.url));
    const local = this.#config.slackApi !== undefined;
    if (url.protocol !== "wss:" && !(local && url.protocol === "ws:")) throw new Error("Slack gave an address that is not secure.");
    const socket = new WebSocket(url);
    const stop = () => socket.close();
    signal?.addEventListener("abort", stop, { once: true });
    try {
      await new Promise<void>((resolve, reject) => {
        socket.addEventListener("message", ({ data }) => {
          let envelope: Envelope;
          try { envelope = JSON.parse(String(data)) as Envelope; } catch { return; }
          if (envelope.envelope_id) socket.send(JSON.stringify({ envelope_id: envelope.envelope_id }));
          if (envelope.type === "disconnect") socket.close();
          else if (envelope.type === "events_api") void this.handle(envelope);
        });
        socket.addEventListener("close", () => resolve());
        socket.addEventListener("error", () => reject(new Error("The Slack connection failed.")));
      });
    } finally {
      signal?.removeEventListener("abort", stop);
    }
  }

  async run(signal?: AbortSignal): Promise<void> {
    let wait = 1_000;
    while (!signal?.aborted) {
      const since = Date.now();
      try { await this.connect(signal); }
      catch (error) { this.#log(error instanceof Error ? error.message : String(error)); }
      wait = Date.now() - since > 60_000 ? 1_000 : Math.min(wait * 2, 60_000);
      await delay(wait, undefined, { signal }).catch(() => undefined);
    }
  }
}

if (import.meta.main) {
  const stopping = new AbortController();
  for (const name of ["SIGINT", "SIGTERM"] as const) process.once(name, () => stopping.abort());
  try { await new SlackBridge(readConfig(process.env)).run(stopping.signal); }
  catch (error) { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; }
}
