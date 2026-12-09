import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { BotApiReply } from "../shared/bot-api.ts";
import { requiredScope } from "./request-auth.ts";
import { contactText, TelegramLinks, telegramParts } from "./telegram-links.ts";

const TOKEN = "123456789:AAEabcdefghijklmnopqrstuvwxyz012345";
const folders: string[] = [];
const links: TelegramLinks[] = [];
afterEach(() => {
  for (const one of links.splice(0)) one.stopAll();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});
const wait = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));

interface Message { chatId: number; type?: string; text?: string; fromBot?: boolean; date?: number }

function world(options: { replies?: Array<{ status: number; body: BotApiReply | { error: string } }>; getMe?: { status: number; body: unknown } } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "omb-telegram-"));
  folders.push(dir);
  const asked: Array<{ message: string; thread?: string }> = [];
  const sent: Array<{ chat_id: number; text: string }> = [];
  const calls: string[] = [];
  const replies = [...(options.replies ?? [])];
  const queue: Message[] = [];
  let updateId = 0;
  let refuse = false;
  const fetchFake = (async (url: string | URL, init?: RequestInit) => {
    const [, token, method] = /\/bot([^/]+)\/(\w+)$/.exec(String(url))!;
    calls.push(method!);
    const body = JSON.parse(String(init?.body ?? "{}"));
    const reply = (status: number, payload: unknown) => new Response(JSON.stringify(payload), { status });
    if (token !== TOKEN || refuse) return reply(401, { ok: false });
    if (method === "getMe") return options.getMe ? reply(options.getMe.status, options.getMe.body) : reply(200, { ok: true, result: { is_bot: true, username: "tienda_bot" } });
    if (method === "getUpdates") {
      await new Promise((resolve) => setTimeout(resolve, 2));
      const result = queue.splice(0).map((m) => ({ update_id: ++updateId, message: { message_id: updateId, date: m.date ?? Math.floor(Date.now() / 1000), text: m.text, chat: { id: m.chatId, type: m.type ?? "private" }, from: { is_bot: m.fromBot ?? false } } }));
      return reply(200, { ok: true, result });
    }
    if (method === "sendMessage") { sent.push({ chat_id: body.chat_id, text: body.text }); return reply(200, { ok: true, result: {} }); }
    return reply(200, { ok: true, result: true });
  }) as typeof fetch;
  const telegram = new TelegramLinks({
    dir, fetch: fetchFake, log: () => {}, readEveryMs: 1, pollSeconds: 0,
    botName: (botId) => (botId === "bot-1" ? "Ayudante" : null),
    guest: {
      ask: async (_botId, message, thread) => { asked.push({ message, ...(thread ? { thread } : {}) }); return replies.shift() ?? { status: 200, body: { reply: "Hola, ¿en qué te ayudo?", thread: thread ?? "t1" } }; },
      read: () => null,
    },
  });
  links.push(telegram);
  return { dir, telegram, asked, sent, calls, write: (m: Message) => queue.push(m), refuse: () => { refuse = true; } };
}

describe("Telegram links", () => {
  it("checks the token with Telegram, keeps it out of what the app sees, and saves it mode 600", async () => {
    const w = world();
    expect(w.telegram.view("bot-1")).toEqual({ status: "off", username: null });
    expect(await w.telegram.link("bot-1", { token: TOKEN, language: "es" })).toEqual({ status: "linked", username: "tienda_bot" });
    const file = join(w.dir, "links.json");
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(JSON.stringify(w.telegram.view("bot-1"))).not.toContain(TOKEN);
    expect(readFileSync(file, "utf8")).toContain(TOKEN);
  });

  it("refuses a malformed token, one Telegram rejects, and a bot that does not exist", async () => {
    const w = world();
    await expect(w.telegram.link("bot-1", { token: "nope" })).rejects.toMatchObject({ status: 400 });
    await expect(w.telegram.link("bot-1", { token: "123456789:AAEzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz" })).rejects.toMatchObject({ status: 400 });
    await expect(w.telegram.link("nobody", { token: TOKEN })).rejects.toMatchObject({ status: 404 });
    expect(w.telegram.view("bot-1").status).toBe("off");
  });

  it("answers whoever writes in a private chat, each in a conversation of their own", async () => {
    const w = world({ replies: [{ status: 200, body: { reply: "Sí, enviamos gratis", thread: "t1" } }, { status: 200, body: { reply: "Hola", thread: "t2" } }, { status: 200, body: { reply: "Claro", thread: "t1" } }] });
    await w.telegram.link("bot-1", { token: TOKEN, language: "es" });
    w.write({ chatId: 11, text: "¿Envío gratis?" });
    await wait();
    w.write({ chatId: 22, text: "/start" });
    await wait();
    w.write({ chatId: 11, text: "¿Y a Miami?" });
    await wait();
    expect(w.asked).toEqual([{ message: "¿Envío gratis?" }, { message: "Hola" }, { message: "¿Y a Miami?", thread: "t1" }]);
    expect(w.sent).toEqual([{ chat_id: 11, text: "Sí, enviamos gratis" }, { chat_id: 22, text: "Hola" }, { chat_id: 11, text: "Claro" }]);
  });

  it("never reads groups, channels, other bots or old messages", async () => {
    const w = world();
    await w.telegram.link("bot-1", { token: TOKEN });
    w.write({ chatId: -100, type: "group", text: "hola" });
    w.write({ chatId: -200, type: "supergroup", text: "hola" });
    w.write({ chatId: 33, fromBot: true, text: "hola" });
    w.write({ chatId: 44, text: "viejo", date: Math.floor(Date.now() / 1000) - 7 * 60 * 60 });
    w.write({ chatId: 55 });
    await wait();
    expect(w.asked).toEqual([]);
  });

  it("shows when Telegram stops taking the token, and unlinks cleanly", async () => {
    const w = world();
    await w.telegram.link("bot-1", { token: TOKEN });
    w.refuse();
    await wait();
    expect(w.telegram.view("bot-1").status).toBe("refused");
    expect(await w.telegram.unlink("bot-1")).toBe(true);
    expect(w.telegram.view("bot-1").status).toBe("off");
    expect(readFileSync(join(w.dir, "links.json"), "utf8")).not.toContain(TOKEN);
    expect(await w.telegram.unlink("bot-1")).toBe(false);
  });

  it("is reachable by the owner and admins only", () => {
    expect(requiredScope("GET", "/api/telegram/bots/bot-1")).toBe("admin");
    expect(requiredScope("POST", "/api/telegram/bots/bot-1")).toBe("admin");
    expect(requiredScope("DELETE", "/api/telegram/bots/bot-1")).toBe("admin");
  });
});

describe("Telegram text", () => {
  it("splits a long reply, and turns /start into a greeting", () => {
    expect(telegramParts(`${"a".repeat(3_000)}\n${"b".repeat(3_000)}`)).toEqual(["a".repeat(3_000), "b".repeat(3_000)]);
    expect(contactText("/start")).toBe("Hola");
    expect(contactText("/start promo")).toBe("Hola");
    expect(contactText("hola /start")).toBe("hola /start");
  });
});
