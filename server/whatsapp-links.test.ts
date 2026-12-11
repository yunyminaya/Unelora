import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { BotApiReply } from "../shared/bot-api.ts";
import { requiredScope } from "./request-auth.ts";
import { HANDOFF_MS, maskedNumber, PER_CONTACT_HOUR, privateChat, WhatsAppLinks, whatsappParts, type GuestBot, type WhatsAppEvents, type WhatsAppLine } from "./whatsapp-links.ts";
import { chatNumber, messageText, withoutDevice } from "./whatsapp-baileys.ts";
import { AUDIENCE_FILE, AUDIENCE_KEY_FILE } from "./whatsapp-audience.ts";
import { parseAudienceNumbers } from "../shared/whatsapp-audience.ts";

const SELF = "15551234567@s.whatsapp.net";
const SELF_LID = "98765@lid";
const CUSTOMER = "15559990000@s.whatsapp.net";
const CUSTOMER_LID = "4455@lid";
const OTHER = "15558880000@s.whatsapp.net";
const folders: string[] = [];
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

function world(options: { replies?: Array<{ status: number; body: BotApiReply | { error: string } }>; read?: () => BotApiReply | null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "omb-whatsapp-"));
  folders.push(dir);
  const asked: Array<{ botId: string; message: string; thread?: string }> = [];
  const sent: Array<{ chat: string; text: string }> = [];
  const told: Array<{ botId: string; number: string | null; preview: string }> = [];
  const replies = [...(options.replies ?? [{ status: 200, body: { reply: "Hola", thread: "t1" } }])];
  let events: WhatsAppEvents | undefined;
  let loggedOut = false;
  let stopped = 0;
  let clock = 1_000_000;
  let next = 0;
  const guest: GuestBot = {
    ask: async (botId, message, thread) => { asked.push({ botId, message, ...(thread ? { thread } : {}) }); return replies.shift() ?? { status: 200, body: { reply: "otra", thread: thread ?? "t1" } }; },
    read: () => (options.read ? options.read() : null),
  };
  const links = new WhatsAppLinks({
    guest, dir, now: () => clock, log: () => {}, readEveryMs: 1,
    botName: (botId) => (botId === "bot-1" ? "Ayudante" : null),
    unknown: (botId, who) => { told.push({ botId, ...who }); },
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
  const line = (over: Partial<WhatsAppLine> = {}): WhatsAppLine => ({ id: `in-${next++}`, chat: CUSTOMER, fromMe: false, text: "¿Tienen envío gratis?", at: clock, ...over });
  return {
    dir, links, asked, sent, told,
    get events() { return events!; },
    get loggedOut() { return loggedOut; },
    get stopped() { return stopped; },
    tick: (ms: number) => { clock += ms; },
    line,
    /** Linked and answering everyone, as before customer lists existed, unless `audience` says otherwise. */
    async linked(audience: unknown = { mode: "everyone", customers: [], never: [] }) {
      await links.link("bot-1", { language: "es" });
      events!.qr("QR-CODE");
      events!.open({ chats: [SELF, SELF_LID], number: "15551234567" });
      if (audience !== null) links.setAudience("bot-1", audience);
    },
  };
}

describe("WhatsApp links", () => {
  it("shows the QR to scan, then the linked account by its last digits only", async () => {
    const w = world();
    expect(w.links.view("bot-1").status).toBe("off");
    await w.links.link("bot-1", { language: "es" });
    w.events.qr("QR-CODE");
    expect(w.links.view("bot-1")).toMatchObject({ status: "scan", qr: "QR-CODE", account: null });
    w.events.open({ chats: [SELF], number: "15551234567" });
    expect(w.links.view("bot-1")).toMatchObject({ status: "linked", qr: null, account: "…4567" });
    const saved = readFileSync(join(w.dir, "links.json"), "utf8");
    expect(saved).not.toContain("15551234567");
    if (process.platform !== "win32") expect(statSync(join(w.dir, "links.json")).mode & 0o777).toBe(0o600);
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

  it("answers whoever writes in a private chat, in a fenced conversation of their own", async () => {
    const w = world({ replies: [{ status: 200, body: { reply: "Sí, en todo EE. UU.", thread: "t1" } }, { status: 200, body: { reply: "Hola", thread: "t2" } }] });
    await w.linked();
    w.events.line(w.line());
    await settle();
    w.events.line(w.line({ chat: CUSTOMER_LID, text: "Hola" }));
    await settle();
    expect(w.asked).toEqual([{ botId: "bot-1", message: "¿Tienen envío gratis?" }, { botId: "bot-1", message: "Hola" }]);
    expect(w.sent).toEqual([{ chat: CUSTOMER, text: "Sí, en todo EE. UU." }, { chat: CUSTOMER_LID, text: "Hola" }]);
  });

  it("keeps each contact's conversation going, and starts a new one after a day of silence", async () => {
    const w = world({ replies: [{ status: 200, body: { reply: "a", thread: "t1" } }, { status: 200, body: { reply: "b", thread: "t1" } }, { status: 200, body: { reply: "c", thread: "t9" } }, { status: 200, body: { reply: "d", thread: "t5" } }] });
    await w.linked();
    w.events.line(w.line({ text: "uno" }));
    await settle();
    w.events.line(w.line({ text: "dos" }));
    await settle();
    w.events.line(w.line({ chat: OTHER, text: "otro cliente" }));
    await settle();
    w.tick(25 * 60 * 60_000);
    w.events.line(w.line({ text: "tres" }));
    await settle();
    expect(w.asked).toEqual([
      { botId: "bot-1", message: "uno" },
      { botId: "bot-1", message: "dos", thread: "t1" },
      { botId: "bot-1", message: "otro cliente" },
      { botId: "bot-1", message: "tres" },
    ]);
  });

  it("never reads groups, broadcasts or the account's own chat", async () => {
    const w = world();
    await w.linked();
    for (const chat of ["1203630@g.us", "status@broadcast", SELF, SELF_LID]) w.events.line(w.line({ chat }));
    await settle();
    expect(w.asked).toEqual([]);
  });

  it("stays quiet in a chat for a while once the owner writes there themselves", async () => {
    const w = world();
    await w.linked();
    w.events.line(w.line({ fromMe: true, text: "Te atiendo yo" }));
    w.events.line(w.line());
    await settle();
    expect(w.asked).toEqual([]);
    w.events.line(w.line({ chat: OTHER }));
    await settle();
    expect(w.asked).toHaveLength(1);
    w.tick(HANDOFF_MS + 1);
    w.events.line(w.line());
    await settle();
    expect(w.asked).toHaveLength(2);
  });

  it("does not answer its own replies, a line seen twice, or history replayed on connect", async () => {
    const w = world();
    await w.linked();
    w.events.line(w.line());
    await settle();
    w.events.line({ id: "sent-0", chat: CUSTOMER, fromMe: true, text: "Hola", at: Date.now() });
    const twice = w.line({ text: "dos veces" });
    w.events.line(twice);
    w.events.line(twice);
    w.events.line(w.line({ text: "viejo", at: 0 }));
    await settle();
    expect(w.asked.map((one) => one.message)).toEqual(["¿Tienen envío gratis?", "dos veces"]);
    w.events.line(w.line());
    await settle();
    expect(w.asked).toHaveLength(3);
  });

  it("limits how many turns one contact starts in an hour", async () => {
    const w = world();
    await w.linked();
    for (let i = 0; i < PER_CONTACT_HOUR + 5; i++) w.events.line(w.line({ text: `m${i}` }));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(w.asked).toHaveLength(PER_CONTACT_HOUR);
  });

  it("waits for a slow reply, and tells the contact once while it waits on the owner", async () => {
    let calls = 0;
    const w = world({ replies: [{ status: 202, body: { thread: "t1", status: "needs_approval" } }], read: () => (++calls < 4 ? { thread: "t1", status: "needs_approval" } : { reply: "Listo, aprobado", thread: "t1" }) });
    await w.linked();
    w.events.line(w.line());
    await expect.poll(() => w.sent.map((one) => one.text)).toEqual(["Déjame consultarlo y te respondo en breve.", "Listo, aprobado"]);
  });

  it("apologises, without naming Unelora, when the turn can't start", async () => {
    const w = world({ replies: [{ status: 403, body: { error: "This bot's AI can't take Bot API calls." } }] });
    await w.linked();
    w.events.line(w.line());
    await settle();
    expect(w.sent).toEqual([{ chat: CUSTOMER, text: "Disculpa, ahora no puedo responder. Te escribiremos pronto." }]);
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
    const again = new WhatsAppLinks({ guest: { ask: async () => ({ status: 500, body: { error: "x" } }), read: () => null }, dir: w.dir, botName: () => "Ayudante", log: () => {},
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

describe("WhatsApp: who it answers", () => {
  it("starts a new link answering everyone, with both lists empty", async () => {
    const w = world({ replies: [{ status: 200, body: { reply: "Sí", thread: "t1" } }] });
    await w.linked(null);
    expect(w.links.view("bot-1").audience).toEqual({ mode: "everyone", customers: [], never: [], note: "", pending: [] });
    w.events.line(w.line({ number: "15559990000" }));
    await settle();
    expect(w.asked).toEqual([{ botId: "bot-1", message: "¿Tienen envío gratis?" }]);
    expect(w.sent).toEqual([{ chat: CUSTOMER, text: "Sí" }]);
    expect(w.told).toEqual([]);
  });

  it("in list mode answers nobody until a customer is on it, and tells the owner who wrote", async () => {
    const w = world();
    await w.linked({ mode: "list", customers: [], never: [] });
    w.events.line(w.line({ number: "15559990000" }));
    await settle();
    expect(w.asked).toEqual([]);
    expect(w.sent).toEqual([]);
    expect(w.told).toEqual([{ botId: "bot-1", number: "15559990000", preview: "¿Tienen envío gratis?" }]);
    expect(w.links.view("bot-1").audience!.pending).toEqual([{ chat: CUSTOMER, number: "15559990000", at: expect.any(Number), count: 1, preview: "¿Tienen envío gratis?" }]);
  });

  it("answers a customer on the list, by number or through the number behind a LID chat", async () => {
    const w = world();
    await w.linked({ mode: "list", customers: ["+1 (555) 999-0000"], never: [] });
    expect(w.links.view("bot-1").audience!.customers).toEqual(["15559990000"]);
    w.events.line(w.line({ number: "15559990000" }));
    await settle();
    w.events.line(w.line({ chat: CUSTOMER_LID, number: "15559990000", text: "otra vez" }));
    await settle();
    w.events.line(w.line({ chat: OTHER, number: "15558880000", text: "¿quién eres?" }));
    await settle();
    expect(w.asked.map((one) => one.message)).toEqual(["¿Tienen envío gratis?", "otra vez"]);
    expect(w.told).toEqual([{ botId: "bot-1", number: "15558880000", preview: "¿quién eres?" }]);
  });

  it("never answers a number on the never list, in either mode, written with or without its country code", async () => {
    const w = world();
    await w.linked({ mode: "everyone", customers: [], never: ["555 999 0000"] });
    w.events.line(w.line({ number: "15559990000" }));
    await settle();
    w.links.setAudience("bot-1", { mode: "list", customers: ["+15559990000"], never: ["5559990000"] });
    w.events.line(w.line({ number: "15559990000", text: "hola" }));
    await settle();
    expect(w.asked).toEqual([]);
    expect(w.told).toEqual([]);
    expect(w.links.view("bot-1").audience!.pending).toEqual([]);
    w.events.line(w.line({ chat: OTHER, number: "15558880000" }));
    await settle();
    expect(w.asked).toHaveLength(0);
    w.links.setAudience("bot-1", { mode: "everyone", customers: [], never: ["5559990000"] });
    w.events.line(w.line({ chat: OTHER, number: "15558880000", text: "de nuevo" }));
    await settle();
    expect(w.asked.map((one) => one.message)).toEqual(["de nuevo"]);
  });

  it("sends the owner's note once to a new number, tells the owner once, and counts what follows", async () => {
    const w = world();
    await w.linked({ mode: "list", customers: [], never: [], note: "Hola, este número es solo para clientes." });
    for (const text of ["uno", "dos", "tres"]) { w.events.line(w.line({ number: "15559990000", text })); await settle(); }
    expect(w.sent).toEqual([{ chat: CUSTOMER, text: "Hola, este número es solo para clientes." }]);
    expect(w.told).toHaveLength(1);
    expect(w.asked).toEqual([]);
    expect(w.links.view("bot-1").audience!.pending[0]).toMatchObject({ count: 3, preview: "tres" });
  });

  it("lets the owner sort a number that wrote: a customer is answered from then on, never-answer stays quiet", async () => {
    const w = world();
    await w.linked({ mode: "list", customers: [], never: [] });
    w.events.line(w.line({ number: "15559990000" }));
    w.events.line(w.line({ chat: OTHER, number: "15558880000" }));
    w.events.line(w.line({ chat: "777@lid", text: "sin número" }));
    await settle();
    expect(w.links.view("bot-1").audience!.pending).toHaveLength(3);
    w.links.sortPending("bot-1", { chat: CUSTOMER, action: "customer" });
    w.links.sortPending("bot-1", { chat: OTHER, action: "never" });
    w.links.sortPending("bot-1", { chat: "777@lid", action: "customer" });
    expect(w.links.view("bot-1").audience).toMatchObject({ customers: ["15559990000", "777@lid"], never: ["15558880000"], pending: [] });
    expect(() => w.links.sortPending("bot-1", { chat: CUSTOMER, action: "dismiss" })).toThrow(expect.objectContaining({ status: 404 }));
    w.events.line(w.line({ number: "15559990000", text: "ya soy cliente" }));
    w.events.line(w.line({ chat: OTHER, number: "15558880000", text: "¿hola?" }));
    w.events.line(w.line({ chat: "777@lid", text: "yo también" }));
    await settle();
    expect(w.asked.map((one) => one.message).sort()).toEqual(["ya soy cliente", "yo también"]);
  });

  it("still keeps the owner's 30-minute handoff and the hourly limit for customers", async () => {
    const w = world();
    await w.linked({ mode: "list", customers: ["15559990000"], never: [] });
    w.events.line(w.line({ fromMe: true, text: "Te atiendo yo" }));
    w.events.line(w.line({ number: "15559990000" }));
    await settle();
    expect(w.asked).toEqual([]);
    w.tick(HANDOFF_MS + 1);
    for (let i = 0; i < PER_CONTACT_HOUR + 2; i++) { w.events.line(w.line({ number: "15559990000", text: `m${i}` })); await settle(); }
    expect(w.asked.length).toBeLessThanOrEqual(PER_CONTACT_HOUR);
  });

  it("tells the owner about at most a few new numbers an hour", async () => {
    const w = world();
    await w.linked({ mode: "list", customers: [], never: [] });
    for (let i = 0; i < 15; i++) w.events.line(w.line({ chat: `1555000${String(i).padStart(4, "0")}@s.whatsapp.net`, number: `1555000${String(i).padStart(4, "0")}` }));
    await settle();
    expect(w.told).toHaveLength(10);
    expect(w.links.view("bot-1").audience!.pending).toHaveLength(15);
  });

  it("refuses a list entry that isn't a phone number, and a link that doesn't exist", async () => {
    const w = world();
    await w.linked(null);
    expect(() => w.links.setAudience("bot-1", { mode: "list", customers: ["mamá"], never: [] })).toThrow(expect.objectContaining({ status: 400 }));
    expect(() => w.links.setAudience("bot-1", { mode: "todos", customers: [], never: [] })).toThrow(expect.objectContaining({ status: 400 }));
    expect(() => w.links.setAudience("nobody", { mode: "list", customers: [], never: [] })).toThrow(expect.objectContaining({ status: 404 }));
  });

  it("keeps the lists sealed on disk, under a key of their own, and reads them back after a restart", async () => {
    const w = world();
    await w.linked({ mode: "list", customers: ["+18095551234"], never: ["+18095559876"] });
    const sealed = readFileSync(join(w.dir, AUDIENCE_FILE));
    expect(sealed.toString("latin1")).not.toContain("8095551234");
    expect(readFileSync(join(w.dir, "links.json"), "utf8")).not.toContain("8095551234");
    if (process.platform !== "win32") {
      expect(statSync(join(w.dir, AUDIENCE_FILE)).mode & 0o777).toBe(0o600);
      expect(statSync(join(w.dir, AUDIENCE_KEY_FILE)).mode & 0o777).toBe(0o600);
    }
    const again = new WhatsAppLinks({ guest: { ask: async () => ({ status: 500, body: { error: "x" } }), read: () => null }, dir: w.dir, botName: () => "Ayudante", log: () => {}, connect: async () => ({ send: async () => undefined, typing: async () => {}, logout: async () => {}, stop: () => {} }) });
    expect(again.view("bot-1").audience).toMatchObject({ mode: "list", customers: ["18095551234"], never: ["18095559876"] });
  });

  it("answers nobody new when the sealed lists can't be opened, and refuses changes until they are restored", async () => {
    const w = world();
    await w.linked({ mode: "everyone", customers: [], never: [] });
    writeFileSync(join(w.dir, AUDIENCE_KEY_FILE), "00".repeat(32));
    const asked: string[] = [];
    let line: ((one: WhatsAppLine) => void) | undefined;
    const again = new WhatsAppLinks({ guest: { ask: async (_bot, message) => { asked.push(message); return { status: 200, body: { reply: "x", thread: "t" } }; }, read: () => null }, dir: w.dir, botName: () => "Ayudante", log: () => {},
      connect: async (_folder, events) => { line = events.line; events.open({ chats: [SELF], number: "15551234567" }); return { send: async () => undefined, typing: async () => {}, logout: async () => {}, stop: () => {} }; } });
    again.resume();
    await settle();
    line!({ id: "x1", chat: CUSTOMER, number: "15559990000", fromMe: false, text: "hola", at: Date.now() });
    await settle();
    expect(asked).toEqual([]);
    expect(again.view("bot-1").audience!.mode).toBe("list");
    expect(() => again.setAudience("bot-1", { mode: "everyone", customers: [], never: [] })).toThrow(expect.objectContaining({ status: 503 }));
  });

  it("forgets a link's lists when it is unlinked", async () => {
    const w = world();
    await w.linked({ mode: "list", customers: ["+18095551234"], never: [] });
    await w.links.unlink("bot-1");
    const again = new WhatsAppLinks({ guest: { ask: async () => ({ status: 500, body: { error: "x" } }), read: () => null }, dir: w.dir, botName: () => "Ayudante", log: () => {}, connect: async () => ({ send: async () => undefined, typing: async () => {}, logout: async () => {}, stop: () => {} }) });
    expect(again.view("bot-1").audience).toBeNull();
  });

  it("is reachable by the owner and admins only", () => {
    expect(requiredScope("PUT", "/api/whatsapp/bots/bot-1/audience")).toBe("admin");
    expect(requiredScope("POST", "/api/whatsapp/bots/bot-1/pending")).toBe("admin");
  });
});

describe("WhatsApp numbers", () => {
  it("finds the number behind a chat, from its own address or the number form beside a LID chat", () => {
    expect(chatNumber("15559990000@s.whatsapp.net")).toBe("15559990000");
    expect(chatNumber("15559990000:12@s.whatsapp.net")).toBe("15559990000");
    expect(chatNumber("4455@lid", "15559990000@s.whatsapp.net")).toBe("15559990000");
    expect(chatNumber("4455@lid", "4455@lid")).toBeNull();
    expect(chatNumber("4455@lid")).toBeNull();
  });

  it("reads numbers from pasted text, a CSV export and a contacts file", () => {
    expect(parseAudienceNumbers("+1 809 555 1234\n(809) 555-9876, 0034 612 345 678\nhola")).toEqual({ numbers: ["18095551234", "8095559876", "34612345678"], skipped: 0 });
    expect(parseAudienceNumbers("Name,Phone 1 - Value\nAna,+1 809-555-1234 ::: +1 809-555-0000\nLuis,12345678901234567")).toEqual({ numbers: ["18095551234", "18095550000"], skipped: 1 });
    expect(parseAudienceNumbers("BEGIN:VCARD\nFN:Ana\nTEL;TYPE=CELL:+1 809 555 1234\nitem1.TEL:+34 612 345 678\nTEL;VALUE=uri:tel:+44-20-7946-0958\nEND:VCARD")).toEqual({ numbers: ["18095551234", "34612345678", "442079460958"], skipped: 0 });
  });
});

describe("WhatsApp text", () => {
  it("splits a long reply into parts at line breaks", () => {
    const long = `${"a".repeat(3_000)}\n${"b".repeat(3_000)}`;
    expect(whatsappParts(long)).toEqual(["a".repeat(3_000), "b".repeat(3_000)]);
    expect(whatsappParts("x".repeat(100_000))).toHaveLength(10);
  });

  it("knows a private chat from a group, a broadcast, a status or a channel", () => {
    expect(privateChat(CUSTOMER)).toBe(true);
    expect(privateChat(CUSTOMER_LID)).toBe(true);
    for (const chat of ["1203630@g.us", "status@broadcast", "123@broadcast", "1203@newsletter", ""]) expect(privateChat(chat), chat).toBe(false);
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
