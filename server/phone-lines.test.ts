import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";

import type { BotApiReply } from "../shared/bot-api.ts";
import { requiredScope } from "./request-auth.ts";
import { PhoneLines, twilioSignature, xml, type OutsideBot } from "./phone-lines.ts";

const SID = `AC${"1".repeat(32)}`;
const TOKEN = "f".repeat(32);
const NUMBER_SID = `PN${"3".repeat(32)}`;
const OTHER_SID = `PN${"4".repeat(32)}`;
const HOOKS = "https://unelora.acme.test";
const CALL = `CA${"2".repeat(32)}`;
const LINE = "+15550000000";
const folders: string[] = [];
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });

function world(options: { reply?: BotApiReply | { error: string }; status?: number; hooks?: string; laterReply?: string; askFails?: boolean } = {}) {
  const twilio: Array<{ url: string; form: URLSearchParams | null }> = [];
  const asked: Array<{ botId: string; message: string; thread?: string }> = [];
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const auth = (init?.headers as Record<string, string> | undefined)?.authorization;
    if (auth !== `Basic ${Buffer.from(`${SID}:${TOKEN}`).toString("base64")}`) return new Response("{}", { status: 401 });
    twilio.push({ url, form: init?.body ? new URLSearchParams(String(init.body)) : null });
    if (url.endsWith("/IncomingPhoneNumbers.json?PageSize=200")) {
      return Response.json({ incoming_phone_numbers: [{ sid: NUMBER_SID, phone_number: LINE, friendly_name: "Front desk" }, { sid: OTHER_SID, phone_number: "+15550000001" }] });
    }
    return Response.json({ sid: "ok" }, { status: 201 });
  }) as typeof fetch;
  let reads = 0;
  const bots: OutsideBot = {
    ask: async (botId, message, thread) => {
      asked.push({ botId, message, thread });
      if (options.askFails) throw new Error("engine crashed");
      return { status: options.status ?? 200, body: options.reply ?? { reply: "Abrimos a las 9 & cerramos a las 5", thread: "th1" } };
    },
    read: (_botId, thread) => (++reads > 1 && options.laterReply ? { reply: options.laterReply, thread } : { thread, status: "working" }),
  };
  const folder = mkdtempSync(join(tmpdir(), "phone-lines-"));
  folders.push(folder);
  const file = join(folder, "phone-lines.json");
  const lines = new PhoneLines({ bots, hooksBaseUrl: () => options.hooks ?? HOOKS, botExists: (id) => id === "sales" || id === "support", file, fetchImpl, log: () => {}, readEveryMs: 1 });
  return { lines, twilio, asked, file };
}

async function hook(lines: PhoneLines, path: string, fields: Record<string, string>, signature?: string, splitAt?: number): Promise<{ status: number; body: string }> {
  const body = new URLSearchParams(fields);
  const bytes = Buffer.from(body.toString());
  const req = Readable.from(splitAt === undefined ? [bytes] : [bytes.subarray(0, splitAt), bytes.subarray(splitAt)]) as unknown as IncomingMessage;
  Object.assign(req, { method: "POST", url: path, headers: { "content-type": "application/x-www-form-urlencoded", host: "evil.example",
    "x-twilio-signature": signature ?? twilioSignature(TOKEN, `${HOOKS}${path}`, body) } });
  let status = 0;
  let text = "";
  const res = { writeHead(code: number) { status = code; return this; }, end(chunk?: string) { text = chunk ?? ""; return this; } } as unknown as ServerResponse;
  const handled = await lines.door(req, res, new URL(path, "http://localhost"));
  expect(handled).toBe(true);
  return { status, body: text };
}

const sms = (from: string, body = "¿A qué hora abren?") => ({ AccountSid: SID, MessageSid: `SM${Math.random().toString(16).slice(2).padEnd(32, "0")}`, From: from, To: LINE, Body: body });

async function connected(options: Parameters<typeof world>[0] = {}, allowFrom: "anyone" | string[] = "anyone") {
  const w = world(options);
  await w.lines.connect({ sid: SID, token: TOKEN });
  await w.lines.assign("sales", { numberSid: NUMBER_SID, allowFrom, language: "es-US", greeting: "Hola, habla Ventas." });
  return w;
}

describe("phone lines", () => {
  it("connects an account, keeps the token only in its own file and never shows it", async () => {
    const { lines, file } = world();
    await expect(lines.connect({ sid: SID, token: "0".repeat(32) })).rejects.toThrow(/refused/);
    await lines.connect({ sid: SID, token: TOKEN });
    expect(JSON.stringify(lines.view())).not.toContain(TOKEN);
    expect(lines.view()).toMatchObject({ connected: true, account: "AC1111…1111" });
    expect(readFileSync(file, "utf8")).toContain(TOKEN);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("gives a number to a bot and points the number at this server", async () => {
    const { lines, twilio } = await connected();
    const update = twilio.find((call) => call.url.endsWith(`/IncomingPhoneNumbers/${NUMBER_SID}.json`));
    expect(Object.fromEntries(update!.form!)).toEqual({ SmsUrl: `${HOOKS}/hooks/twilio/sms`, SmsMethod: "POST", VoiceUrl: `${HOOKS}/hooks/twilio/voice`, VoiceMethod: "POST" });
    expect(lines.linesOf("sales")).toMatchObject([{ number: LINE, botId: "sales", allowFrom: "anyone" }]);
    expect((await lines.numbers()).map((one) => one.botId)).toEqual(["sales", null]);
  });

  it("gives a number out only at a public https address, to a bot that exists, from this account", async () => {
    const w = world({ hooks: "http://localhost:8800" });
    await w.lines.connect({ sid: SID, token: TOKEN });
    await expect(w.lines.assign("sales", { numberSid: NUMBER_SID, allowFrom: "anyone" })).rejects.toThrow(/https/);
    const { lines } = world();
    await lines.connect({ sid: SID, token: TOKEN });
    await expect(lines.assign("ghost", { numberSid: NUMBER_SID, allowFrom: "anyone" })).rejects.toThrow(/no such bot/);
    await expect(lines.assign("sales", { numberSid: `PN${"9".repeat(32)}`, allowFrom: "anyone" })).rejects.toThrow(/isn't in this Twilio account/);
    await expect(lines.assign("sales", { numberSid: NUMBER_SID, allowFrom: ["555"] })).rejects.toThrow(/\+15551234567/);
  });

  it("refuses a webhook not signed for this server's own address and this account", async () => {
    const { lines, asked } = await connected();
    const fields = sms("+15551112222");
    expect((await hook(lines, "/hooks/twilio/sms", fields, twilioSignature(TOKEN, "https://evil.example/hooks/twilio/sms", new URLSearchParams(fields)))).status).toBe(403);
    expect((await hook(lines, "/hooks/twilio/sms", fields, "bad")).status).toBe(403);
    expect((await hook(lines, "/hooks/twilio/sms", { ...fields, AccountSid: `AC${"9".repeat(32)}` })).status).toBe(403);
    await lines.settled();
    expect(asked).toHaveLength(0);
  });

  it("answers a text with the bot's reply from the same number, in one thread per caller", async () => {
    const { lines, twilio, asked } = await connected();
    expect(await hook(lines, "/hooks/twilio/sms", sms("+15551112222"))).toMatchObject({ status: 200, body: expect.stringContaining("<Response/>") });
    await lines.settled();
    await hook(lines, "/hooks/twilio/sms", sms("+15551112222", "¿Y los sábados?"));
    await lines.settled();
    expect(asked.map((one) => [one.botId, one.thread])).toEqual([["sales", undefined], ["sales", "th1"]]);
    const sent = twilio.filter((call) => call.url.endsWith("/Messages.json")).map((call) => Object.fromEntries(call.form!));
    expect(sent[0]).toEqual({ From: LINE, To: "+15551112222", Body: "Abrimos a las 9 & cerramos a las 5" });
  });

  it("waits for a slow bot and texts its reply when it comes", async () => {
    const { lines, twilio } = await connected({ reply: { thread: "th1", status: "working" }, laterReply: "Listo, ya está." });
    await hook(lines, "/hooks/twilio/sms", sms("+15551112222"));
    await lines.settled();
    expect(twilio.filter((call) => call.url.endsWith("/Messages.json")).map((call) => call.form!.get("Body"))).toEqual(["Listo, ya está."]);
  });

  it("lets only the chosen numbers reach a line, and limits each one", async () => {
    const { lines, asked } = await connected({}, ["+15551112222"]);
    await hook(lines, "/hooks/twilio/sms", sms("+15559998888"));
    await lines.settled();
    expect(asked).toHaveLength(0);
    expect((await hook(lines, "/hooks/twilio/voice", { AccountSid: SID, CallSid: CALL, From: "+15559998888", To: LINE })).body).toContain("<Reject/>");
    for (let i = 0; i < 35; i++) await hook(lines, "/hooks/twilio/sms", sms("+15551112222"));
    await lines.settled();
    expect(asked).toHaveLength(30);
  });

  it("holds a call: greets, listens, waits for the bot and speaks its reply", async () => {
    const { lines } = await connected({ reply: { thread: "th1", status: "working" }, laterReply: "Abrimos <a las 9>" });
    const call = (path: string, extra: Record<string, string> = {}) => hook(lines, path, { AccountSid: SID, CallSid: CALL, From: "+15551112222", To: LINE, ...extra });
    expect((await call("/hooks/twilio/voice")).body).toContain("<Say language=\"es-US\">Hola, habla Ventas.</Say>");
    expect((await call("/hooks/twilio/voice/heard", { SpeechResult: "" })).body).toContain("Perdona, no te entendí.");
    expect((await call("/hooks/twilio/voice/heard", { SpeechResult: "¿A qué hora abren?" })).body).toContain("/hooks/twilio/voice/wait");
    let body = "";
    for (let i = 0; i < 10 && !body.includes("Abrimos"); i++) {
      await new Promise((resolve) => setTimeout(resolve, 2));
      body = (await call("/hooks/twilio/voice/wait")).body;
    }
    expect(body).toContain("Abrimos &lt;a las 9");
    expect(body).toContain("<Gather input=\"speech\"");
  });

  it("tells a caller the line is busy when the bot fails, instead of leaving the failure unhandled", async () => {
    const { lines } = await connected({ askFails: true });
    const call = (path: string, extra: Record<string, string> = {}) => hook(lines, path, { AccountSid: SID, CallSid: CALL, From: "+15551112222", To: LINE, ...extra });
    expect((await call("/hooks/twilio/voice/heard", { SpeechResult: "hola" })).body).toContain("/hooks/twilio/voice/wait");
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect((await call("/hooks/twilio/voice/wait")).body).toContain("ahora no puedo responder");
  });

  it("reads a signed body that arrives split across chunks", async () => {
    const { lines, asked } = await connected();
    const fields = sms("+15551112222", "¿Qué día abren?");
    const raw = Buffer.from(new URLSearchParams(fields).toString());
    const split = raw.indexOf("%C3") >= 0 ? raw.indexOf("%C3") + 2 : 10;
    expect((await hook(lines, "/hooks/twilio/sms", fields, undefined, split)).status).toBe(200);
    await lines.settled();
    expect(asked.at(-1)?.message).toBe("¿Qué día abren?");
  });

  it("releases a number, and disconnecting forgets the account and every line", async () => {
    const { lines, twilio } = await connected();
    expect(await lines.release(NUMBER_SID)).toBe(true);
    expect(Object.fromEntries(twilio.at(-1)!.form!)).toEqual({ SmsUrl: "", VoiceUrl: "" });
    expect(lines.linesOf("sales")).toEqual([]);
    await lines.assign("support", { numberSid: NUMBER_SID, allowFrom: "anyone" });
    await lines.disconnect();
    expect(lines.view()).toEqual({ connected: false, account: null, lines: [] });
    expect((await hook(lines, "/hooks/twilio/sms", sms("+15551112222"))).status).toBe(404);
  });

  it("leaves connecting an account and giving out numbers to the owner and admins", () => {
    for (const [method, path] of [["GET", "/api/phone-lines"], ["PUT", "/api/phone-lines/account"], ["DELETE", "/api/phone-lines/account"], ["GET", "/api/phone-lines/numbers"],
      ["PUT", "/api/phone-lines/bots/sales"], ["DELETE", `/api/phone-lines/numbers/${NUMBER_SID}`]] as const) {
      expect(requiredScope(method, path, { sharedComputers: true })).toBe("admin");
    }
  });

  it("keeps text safe for TwiML", () => {
    expect(xml("a<b>&\"'\u0007c")).toBe("a&lt;b&gt;&amp;&quot;&apos;c");
  });
});
