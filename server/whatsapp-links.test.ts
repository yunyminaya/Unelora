import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { BotApiReply } from "../shared/bot-api.ts";
import { requiredScope } from "./request-auth.ts";
import { maskedNumber, WHATSAPP_REPLY_MARK, WhatsAppLinks, whatsappParts, type OwnerApprovals, type OwnerBot, type PendingApproval, type WhatsAppEvents, type WhatsAppLine } from "./whatsapp-links.ts";
import { messageText, withoutDevice } from "./whatsapp-baileys.ts";

const SELF = "15551234567@s.whatsapp.net";
const SELF_LID = "98765@lid";
const FRIEND = "15559990000@s.whatsapp.net";
const folders: string[] = [];
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

function world(options: { available?: boolean; replies?: Array<{ status: number; body: BotApiReply | { error: string } }>; reads?: Array<BotApiReply | null>; card?: () => PendingApproval | null; answerOk?: boolean; read?: () => BotApiReply | null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "omb-whatsapp-"));
  folders.push(dir);
  const asked: Array<{ botId: string; message: string; thread?: string }> = [];
  const sent: Array<{ chat: string; text: string }> = [];
  const replies = [...(options.replies ?? [{ status: 200, body: { reply: "Hola", thread: "t1" } }])];
  const reads = [...(options.reads ?? [])];
  let events: WhatsAppEvents | undefined;
  let loggedOut = false;
  let stopped = 0;
  let clock = 1_000_000;
  let next = 0;
  const owner: OwnerBot = {
    available: () => options.available ?? true,
    ask: async (botId, message, thread) => { asked.push({ botId, message, ...(thread ? { thread } : {}) }); return replies.shift() ?? { status: 200, body: { reply: "otra", thread: thread ?? "t1" } }; },
    read: () => (options.read ? options.read() : reads.length ? reads.shift()! : null),
  };
  const decisions: Array<{ threadId: string; requestId: string; allow: boolean }> = [];
  const approvals: OwnerApprovals = {
    pending: () => options.card?.() ?? null,
    answer: async (_botId, threadId, requestId, allow) => { decisions.push({ threadId, requestId, allow }); return options.answerOk ?? true; },
  };
  const links = new WhatsAppLinks({
    owner, approvals, dir, now: () => clock, log: () => {}, readEveryMs: 1,
    botName: (botId) => (botId === "bot-1" ? "Ayudante" : null),
    connect: async (_folder, given) => {
      events = given;
      return {
        send: async (chat, text) => { sent.push({ chat, text }); return `sent-${sent.length - 1}`; },
        typing: async () => {},
        logout: async () => { loggedOut = true; },
        stop: () => { stopped++; },
      };
    },
  });
  const line = (over: Partial<WhatsAppLine> = {}): WhatsAppLine => ({ id: `in-${next++}`, chat: SELF, fromMe: true, text: "¿Qué hay hoy?", at: clock, ...over });
  return {
    dir, links, asked, sent, decisions,
    get events() { return events!; },
    get loggedOut() { return loggedOut; },
    get stopped() { return stopped; },
    tick: (ms: number) => { clock += ms; },
    line,
    async linked() {
      await links.link("bot-1", { language: "es" });
      events!.qr("QR-CODE");
      events!.open({ chats: [SELF, SELF_LID], number: "15551234567" });
    },
  };
}

describe("WhatsApp links", () => {
  it("shows the QR to scan, then the linked account by its last digits only", async () => {
    const w = world();
    expect(w.links.view("bot-1").status).toBe("off");
    await w.links.link("bot-1", { language: "es" });
    w.events.qr("QR-CODE");
    expect(w.links.view("bot-1")).toMatchObject({ status: "scan", qr: "QR-CODE", account: null, actsAsOwner: true });
    w.events.open({ chats: [SELF], number: "15551234567" });
    expect(w.links.view("bot-1")).toMatchObject({ status: "linked", qr: null, account: "…4567" });
    const saved = readFileSync(join(w.dir, "links.json"), "utf8");
    expect(saved).not.toContain("15551234567");
    expect(statSync(join(w.dir, "links.json")).mode & 0o777).toBe(0o600);
  });

  it("stops showing a QR that has gone stale", async () => {
    const w = world();
    await w.links.link("bot-1", {});
    w.events.qr("QR-CODE");
    w.tick(4 * 60_000);
    expect(w.links.view("bot-1")).toMatchObject({ status: "starting", qr: null });
  });

  it("refuses a bot that does not exist", async () => {
    const w = world();
    await expect(w.links.link("nobody", {})).rejects.toMatchObject({ status: 404 });
  });

  it("answers a line in the self chat as the owner's request, marked as the bot's", async () => {
    const w = world();
    await w.linked();
    w.events.line(w.line({ text: "Revisa el servidor" }));
    await settle();
    expect(w.asked).toEqual([{ botId: "bot-1", message: "Revisa el servidor" }]);
    expect(w.sent).toEqual([{ chat: SELF, text: `${WHATSAPP_REPLY_MARK} *Ayudante*\nHola` }]);
  });

  it("reads the self chat under its LID form too", async () => {
    const w = world();
    await w.linked();
    w.events.line(w.line({ chat: SELF_LID }));
    await settle();
    expect(w.asked).toHaveLength(1);
    expect(w.sent[0]!.chat).toBe(SELF_LID);
  });

  it("never reads what anyone else writes, nor a line the account sent to someone else", async () => {
    const w = world();
    await w.linked();
    w.events.line(w.line({ chat: FRIEND, fromMe: false, text: "hola" }));
    w.events.line(w.line({ chat: FRIEND, fromMe: true, text: "te escribo yo" }));
    w.events.line(w.line({ chat: SELF, fromMe: false }));
    await settle();
    expect(w.asked).toEqual([]);
    expect(w.sent).toEqual([]);
  });

  it("does not answer its own replies, a line seen twice, or history replayed on connect", async () => {
    const w = world();
    await w.linked();
    const once = w.line();
    w.events.line(once);
    w.events.line(once);
    await settle();
    w.events.line(w.line({ id: "sent-0", text: "anything" }));
    w.events.line(w.line({ text: `${WHATSAPP_REPLY_MARK} *Ayudante*\nHola` }));
    w.events.line(w.line({ at: 1_000_000 - 10 * 60_000 }));
    await settle();
    expect(w.asked).toHaveLength(1);
  });

  it("keeps one conversation until /nuevo starts another", async () => {
    const w = world({ replies: [{ status: 200, body: { reply: "uno", thread: "t1" } }, { status: 200, body: { reply: "dos", thread: "t1" } }, { status: 200, body: { reply: "tres", thread: "t2" } }] });
    await w.linked();
    w.events.line(w.line({ text: "primero" }));
    await settle();
    w.events.line(w.line({ text: "segundo" }));
    await settle();
    w.events.line(w.line({ text: "/nuevo" }));
    await settle();
    w.events.line(w.line({ text: "tercero" }));
    await settle();
    expect(w.asked.map((one) => one.thread)).toEqual([undefined, "t1", undefined]);
    expect(w.sent.map((one) => one.text)).toContain(`${WHATSAPP_REPLY_MARK} *Ayudante*\nConversación nueva. ¿Qué hago por ti?`);
  });

  it("waits for a reply that takes time, and says once when an approval is needed", async () => {
    const w = world({
      replies: [{ status: 202, body: { thread: "t1", status: "working" } }],
      reads: [{ thread: "t1", status: "needs_approval" }, { thread: "t1", status: "needs_approval" }, { reply: "Hecho", thread: "t1" }],
    });
    await w.linked();
    w.events.line(w.line());
    await new Promise((resolve) => setTimeout(resolve, 40));
    const texts = w.sent.map((one) => one.text);
    expect(texts.filter((text) => text.includes("aprobación"))).toHaveLength(1);
    expect(texts.at(-1)).toBe(`${WHATSAPP_REPLY_MARK} *Ayudante*\nHecho`);
  });

  it("asks for an ordinary permission in the chat and takes yes as Allow", async () => {
    let answered = false;
    const w = world({
      replies: [{ status: 202, body: { thread: "t1", status: "needs_approval" } }],
      card: () => (answered ? null : { requestId: "r1", title: "Run npm test", detail: "in /work/app", answerable: true }),
      read: () => (answered ? { reply: "Pasaron todas", thread: "t1" } : { thread: "t1", status: "needs_approval" }),
    });
    await w.linked();
    w.events.line(w.line({ text: "Corre las pruebas" }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    const asks = w.sent.filter((one) => one.text.includes("Run npm test"));
    expect(asks).toHaveLength(1);
    expect(asks[0]!.text).toContain("in /work/app");
    expect(asks[0]!.text).toContain("*sí*");
    w.events.line(w.line({ text: "Sí" }));
    answered = true;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(w.decisions).toEqual([{ threadId: "t1", requestId: "r1", allow: true }]);
    expect(w.asked).toHaveLength(1);
    const texts = w.sent.map((one) => one.text);
    expect(texts).toContain(`${WHATSAPP_REPLY_MARK} *Ayudante*\nPermitido. Sigo.`);
    expect(texts.at(-1)).toBe(`${WHATSAPP_REPLY_MARK} *Ayudante*\nPasaron todas`);
  });

  it("takes no as Deny, and says so when the app refused the answer", async () => {
    const w = world({ replies: [{ status: 202, body: { thread: "t1", status: "needs_approval" } }], card: () => ({ requestId: "r1", title: "Delete build", detail: "", answerable: true }), read: () => ({ thread: "t1", status: "needs_approval" }), answerOk: false });
    await w.linked();
    w.events.line(w.line());
    await new Promise((resolve) => setTimeout(resolve, 15));
    w.events.line(w.line({ text: "no" }));
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(w.decisions).toEqual([{ threadId: "t1", requestId: "r1", allow: false }]);
    expect(w.sent.map((one) => one.text)).toContain(`${WHATSAPP_REPLY_MARK} *Ayudante*\nNo pude responder esa aprobación. Respóndela en Unelora.`);
  });

  it("sends a card held for the owner in person to the app, and never takes a yes for it", async () => {
    const w = world({ replies: [{ status: 202, body: { thread: "t1", status: "needs_approval" } }], card: () => ({ requestId: "r1", title: "Add an MCP server", detail: "", answerable: false }), read: () => ({ thread: "t1", status: "needs_approval" }) });
    await w.linked();
    w.events.line(w.line());
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(w.sent.map((one) => one.text)).toContain(`${WHATSAPP_REPLY_MARK} *Ayudante*\nNecesito tu aprobación para esto. Abre la conversación en Unelora para responder.`);
    w.events.line(w.line({ text: "sí" }));
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(w.decisions).toEqual([]);
  });

  it("treats yes as an ordinary line when nothing is waiting", async () => {
    const w = world();
    await w.linked();
    w.events.line(w.line({ text: "sí" }));
    await settle();
    expect(w.asked).toEqual([{ botId: "bot-1", message: "sí" }]);
    expect(w.decisions).toEqual([]);
  });

  it("says so where nobody may act as the owner, and starts no turn", async () => {
    const w = world({ available: false });
    await w.linked();
    w.events.line(w.line());
    await settle();
    expect(w.asked).toEqual([]);
    expect(w.sent[0]!.text).toContain("una sola persona");
    expect(w.links.view("bot-1").actsAsOwner).toBe(false);
  });

  it("forgets the keys when the phone removes the device, and shows a new QR on the next link", async () => {
    const w = world();
    await w.linked();
    const folder = JSON.parse(readFileSync(join(w.dir, "links.json"), "utf8")).links[0].id;
    expect(existsSync(join(w.dir, folder))).toBe(true);
    w.events.closed(true);
    expect(w.links.view("bot-1").status).toBe("logged_out");
    expect(existsSync(join(w.dir, folder))).toBe(false);
    await w.links.link("bot-1", {});
    w.events.qr("NEW-QR");
    expect(w.links.view("bot-1")).toMatchObject({ status: "scan", qr: "NEW-QR" });
  });

  it("unlinks: logs the device out on the phone and deletes its keys", async () => {
    const w = world();
    await w.linked();
    expect(await w.links.unlink("bot-1")).toBe(true);
    expect(w.loggedOut).toBe(true);
    expect(w.links.view("bot-1").status).toBe("off");
    expect(JSON.parse(readFileSync(join(w.dir, "links.json"), "utf8")).links).toEqual([]);
    expect(await w.links.unlink("bot-1")).toBe(false);
  });

  it("connects saved links again when the server starts", async () => {
    const w = world();
    await w.linked();
    w.links.stopAll();
    const again = new WhatsAppLinks({ owner: { available: () => true, ask: async () => ({ status: 500, body: { error: "x" } }), read: () => null }, dir: w.dir, botName: () => "Ayudante", log: () => {},
      connect: async (_folder, events) => { events.open({ chats: [SELF], number: "15551234567" }); return { send: async () => undefined, typing: async () => {}, logout: async () => {}, stop: () => {} }; } });
    again.resume();
    await settle();
    expect(again.view("bot-1")).toMatchObject({ status: "linked", account: "…4567" });
  });

  it("is reachable by the owner and admins only", () => {
    expect(requiredScope("GET", "/api/whatsapp/bots/bot-1")).toBe("admin");
    expect(requiredScope("POST", "/api/whatsapp/bots/bot-1")).toBe("admin");
    expect(requiredScope("DELETE", "/api/whatsapp/bots/bot-1")).toBe("admin");
  });
});

describe("WhatsApp text", () => {
  it("splits a long reply into marked parts at line breaks", () => {
    const long = `${"a".repeat(3_000)}\n${"b".repeat(3_000)}`;
    const parts = whatsappParts("Ayudante", long);
    expect(parts).toHaveLength(2);
    expect(parts[0]).toBe(`${WHATSAPP_REPLY_MARK} *Ayudante*\n${"a".repeat(3_000)}`);
    expect(parts[1]).toBe("b".repeat(3_000));
    expect(whatsappParts("Ayudante", "x".repeat(100_000))).toHaveLength(10);
  });

  it("masks a number to its last four digits", () => {
    expect(maskedNumber("15551234567")).toBe("…4567");
    expect(maskedNumber(null)).toBeNull();
  });

  it("reads plain, extended and disappearing text, and nothing else", () => {
    expect(messageText({ conversation: "hola" })).toBe("hola");
    expect(messageText({ extendedTextMessage: { text: "con enlace" } })).toBe("con enlace");
    expect(messageText({ ephemeralMessage: { message: { conversation: "efímero" } } })).toBe("efímero");
    expect(messageText({ imageMessage: { caption: "foto" } })).toBe("");
    expect(messageText(null)).toBe("");
    expect(withoutDevice("15551234567:12@s.whatsapp.net")).toBe("15551234567@s.whatsapp.net");
  });
});
