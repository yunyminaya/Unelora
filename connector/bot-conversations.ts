import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const THREADS_MAX = 2_000;
const READ_EVERY_MS = 7_000;
const READ_FOR_MS = 30 * 60_000;

type BotAnswer = { reply?: string; thread?: string; status?: string };

/** Asks one bot through its Bot API, keeping each chat's Unelora thread in `stateFile` across restarts. */
export class BotConversations {
  readonly #botUrl: string;
  readonly #botKey: string;
  readonly #stateFile: string;
  readonly #fetch: typeof fetch;
  readonly #log: (line: string) => void;
  readonly #readEveryMs: number;
  readonly #threads: Map<string, string>;

  constructor(config: { botUrl: string; botKey: string; stateFile: string }, { fetchImpl = fetch, log = console.log, readEveryMs = READ_EVERY_MS }: { fetchImpl?: typeof fetch; log?: (line: string) => void; readEveryMs?: number } = {}) {
    this.#botUrl = config.botUrl;
    this.#botKey = config.botKey;
    this.#stateFile = config.stateFile;
    this.#fetch = fetchImpl;
    this.#log = log;
    this.#readEveryMs = readEveryMs;
    this.#threads = new Map(this.#load());
  }

  #load(): Array<[string, string]> {
    try {
      const value: unknown = JSON.parse(readFileSync(this.#stateFile, "utf8"));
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
    mkdirSync(dirname(this.#stateFile), { recursive: true });
    const temporary = `${this.#stateFile}.tmp`;
    writeFileSync(temporary, JSON.stringify([...this.#threads]), { mode: 0o600 });
    renameSync(temporary, this.#stateFile);
  }

  async #bot(init: { method: "GET" | "POST"; query?: string; body?: unknown }): Promise<{ status: number; answer: BotAnswer }> {
    const response = await this.#fetch(`${this.#botUrl}${init.query ?? ""}`, {
      method: init.method, redirect: "error", signal: AbortSignal.timeout(90_000),
      headers: { authorization: `Bearer ${this.#botKey}`, ...(init.body ? { "content-type": "application/json" } : {}) },
      ...(init.body ? { body: JSON.stringify(init.body) } : {}),
    });
    return { status: response.status, answer: await response.json().catch(() => ({})) as BotAnswer };
  }

  /** The bot's reply to `message` in the chat `key`, or a short line saying why there is none. */
  async ask(key: string, message: string): Promise<string> {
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
}
