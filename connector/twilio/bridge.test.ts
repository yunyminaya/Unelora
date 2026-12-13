import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { IncomingMessage } from "node:http";
import { afterEach, describe, expect, it } from "vitest";

import { masked, readConfig, signatureValid, smsParts, twilioSignature, TwilioBridge, xml, type TwilioConfig } from "./bridge.ts";

const SID = `AC${"1".repeat(32)}`;
const TOKEN = "f".repeat(32);
const PUBLIC = "https://phone.acme.test";
const CALL = `CA${"2".repeat(32)}`;
const folders: string[] = [];
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });

function world(options: { allowedFrom?: string[] | null; perHour?: number; botReply?: string; language?: string; callPin?: string; now?: () => number } = {}) {
  const sent: URLSearchParams[] = [];
  const asked: unknown[] = [];
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/hooks/api/bots/")) {
      asked.push(init?.body ? JSON.parse(String(init.body)) : { read: url });
      return Response.json({ reply: options.botReply ?? "Abrimos a las 9 <am> & cerramos a las 5", thread: "t1", status: "done" });
    }
    if (url === `https://api.twilio.com/2010-04-01/Accounts/${SID}/Messages.json`) {
      expect((init?.headers as Record<string, string> | undefined)?.authorization).toBe(`Basic ${Buffer.from(`${SID}:${TOKEN}`).toString("base64")}`);
      sent.push(new URLSearchParams(String(init?.body)));
      return Response.json({ sid: "SM1" }, { status: 201 });
    }
    return new Response("unexpected", { status: 599 });
  }) as typeof fetch;
  const folder = mkdtempSync(join(tmpdir(), "twilio-bridge-"));
  folders.push(folder);
  const config: TwilioConfig = {
    accountSid: SID, authToken: TOKEN, publicUrl: PUBLIC, allowedFrom: options.allowedFrom === undefined ? null : options.allowedFrom,
    perHour: options.perHour ?? 30, callPin: options.callPin ?? null, language: options.language ?? "es-US", greeting: "Hola, ¿en qué te ayudo?",
    botUrl: "https://a.example/hooks/api/bots/b1/messages", botKey: "k".repeat(32), stateFile: join(folder, "threads.json"), port: 0,
  };
  return { bridge: new TwilioBridge(config, { fetchImpl, log: () => {}, readEveryMs: 1, ...(options.now ? { now: options.now } : {}) }), sent, asked };
}

function request(path: string, fields: Record<string, string>, signature?: string): IncomingMessage {
  const body = new URLSearchParams(fields);
  const req = Readable.from([body.toString()]) as unknown as IncomingMessage;
  Object.assign(req, {
    method: "POST", url: path,
    headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": signature ?? twilioSignature(TOKEN, `${PUBLIC}${path}`, body), host: "evil.example" },
  });
  return req;
}

const sms = (from: string, body = "¿A qué hora abren?", sid = `SM${Math.random().toString(16).slice(2).padEnd(32, "0")}`) =>
  ({ AccountSid: SID, MessageSid: sid, From: from, To: "+15550000000", Body: body });

describe("Twilio bridge", () => {
  it("reads its settings and refuses unsafe ones", () => {
    const env = { TWILIO_ACCOUNT_SID: SID, TWILIO_AUTH_TOKEN: TOKEN, TWILIO_PUBLIC_URL: `${PUBLIC}/`, TWILIO_ALLOWED_FROM: "*", TWILIO_LANGUAGE: "es-US", UNELORA_BOT_URL: "https://a.example/hooks/api/bots/b1/messages", UNELORA_BOT_KEY: "k".repeat(32), UNELORA_TWILIO_STATE: "/tmp/t.json" };
    expect(readConfig(env)).toMatchObject({ publicUrl: PUBLIC, allowedFrom: null, greeting: "Hola, ¿en qué te puedo ayudar?", port: 3979, perHour: 30 });
    expect(readConfig({ ...env, TWILIO_ALLOWED_FROM: "+15551112222, +5215553334444" }).allowedFrom).toEqual(["+15551112222", "+5215553334444"]);
    expect(() => readConfig({ ...env, TWILIO_ALLOWED_FROM: "" })).toThrow("TWILIO_ALLOWED_FROM");
    expect(() => readConfig({ ...env, TWILIO_PUBLIC_URL: "http://phone.acme.test" })).toThrow("TWILIO_PUBLIC_URL");
    expect(() => readConfig({ ...env, UNELORA_BOT_URL: "http://a.example/hooks/api/bots/b1/messages" })).toThrow("HTTPS");
    expect(readConfig(env).callPin).toBeNull();
    expect(readConfig({ ...env, TWILIO_CALL_PIN: " 482913 " }).callPin).toBe("482913");
    for (const pin of ["1234", "12ab56", "1".repeat(13)]) expect(() => readConfig({ ...env, TWILIO_CALL_PIN: pin }), pin).toThrow("TWILIO_CALL_PIN");
  });

  it("matches Twilio's published signature example", () => {
    const fields = new URLSearchParams({ CallSid: "CA1234567890ABCDE", Caller: "+12349013030", Digits: "1234", From: "+12349013030", To: "+18005551212" });
    expect(twilioSignature("12345", "https://mycompany.com/myapp.php?foo=1&bar=2", fields)).toBe("0/KCTR6DLpKmkAf8muzZqo1nDgQ=");
    expect(signatureValid("12345", "https://mycompany.com/myapp.php?foo=1&bar=2", fields, "0/KCTR6DLpKmkAf8muzZqo1nDgQ=")).toBe(true);
    expect(signatureValid("12345", "https://mycompany.com/myapp.php?foo=1&bar=2", fields, "x")).toBe(false);
  });

  it("refuses a request that is not signed for the configured address, whatever Host it names", async () => {
    const { bridge, asked } = world();
    const fields = sms("+15551112222");
    const forged = twilioSignature(TOKEN, `https://evil.example/sms`, new URLSearchParams(fields));
    expect((await bridge.receive(request("/sms", fields, forged))).status).toBe(403);
    expect((await bridge.receive(request("/sms", fields, "bad"))).status).toBe(403);
    expect((await bridge.receive(request("/sms", { ...fields, AccountSid: `AC${"9".repeat(32)}` }))).status).toBe(403);
    expect(asked).toHaveLength(0);
  });

  it("answers a text message with the bot's reply, sent from the business number", async () => {
    const { bridge, sent } = world();
    const answer = await bridge.receive(request("/sms", sms("+15551112222")));
    expect(answer).toMatchObject({ status: 200, body: "<Response/>" });
    await answer.work;
    expect(sent).toHaveLength(1);
    expect(Object.fromEntries(sent[0]!)).toEqual({ From: "+15550000000", To: "+15551112222", Body: "Abrimos a las 9 <am> & cerramos a las 5" });
  });

  it("answers WhatsApp on WhatsApp, and ignores repeats and numbers off the list", async () => {
    const { bridge, sent } = world({ allowedFrom: ["+15551112222"] });
    const fields = { ...sms("whatsapp:+15551112222"), To: "whatsapp:+15550000000" };
    await (await bridge.receive(request("/sms", fields))).work;
    await (await bridge.receive(request("/sms", fields))).work;
    await (await bridge.receive(request("/sms", sms("+15559998888")))).work;
    expect(sent.map((s) => [s.get("From"), s.get("To")])).toEqual([["whatsapp:+15550000000", "whatsapp:+15551112222"]]);
  });

  it("limits how often one number reaches the bot", async () => {
    const { bridge, sent } = world({ perHour: 2 });
    for (let i = 0; i < 4; i++) await (await bridge.receive(request("/sms", sms("+15551112222")))).work;
    expect(sent).toHaveLength(2);
  });

  it("holds a phone call: greets, listens, waits for the bot and speaks its reply", async () => {
    const { bridge } = world();
    const call = (path: string, extra: Record<string, string> = {}) => bridge.receive(request(path, { AccountSid: SID, CallSid: CALL, From: "+15551112222", To: "+15550000000", ...extra }));
    expect((await call("/voice")).body).toContain("<Say language=\"es-US\">Hola, ¿en qué te ayudo?</Say>");
    expect((await call("/voice/heard", { SpeechResult: "" })).body).toContain("Perdona, no te entendí.");
    expect((await call("/voice/heard", { SpeechResult: "¿A qué hora abren?" })).body).toContain("<Redirect method=\"POST\">/voice/wait</Redirect>");
    let body = "";
    for (let i = 0; i < 20 && !body.includes("Abrimos"); i++) {
      body = (await call("/voice/wait")).body ?? "";
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(body).toContain("Abrimos a las 9 &lt;am &amp; cerramos a las 5");
    expect(body).toContain("<Gather input=\"speech\"");
  });

  const callFrom = (bridge: TwilioBridge, callSid: string, from = "+15551112222") => async (path: string, extra: Record<string, string> = {}) =>
    (await bridge.receive(request(path, { AccountSid: SID, CallSid: callSid, From: from, To: "+15550000000", ...extra }))).body ?? "";
  const askedThread = (asked: unknown[]) => (asked.at(-1) as { thread?: string } | undefined)?.thread;

  it("never lets a call join its number's conversation on caller ID alone", async () => {
    const { bridge, asked } = world();
    await (await bridge.receive(request("/sms", sms("+15551112222")))).work;
    expect(askedThread(asked)).toBeUndefined();
    await (await bridge.receive(request("/sms", sms("+15551112222")))).work;
    expect(askedThread(asked)).toBe("t1");
    const call = callFrom(bridge, CALL);
    expect(await call("/voice")).not.toContain("dtmf");
    await call("/voice/heard", { SpeechResult: "¿Qué te dije por mensaje?" });
    expect(asked).toHaveLength(3);
    expect(askedThread(asked)).toBeUndefined();
  });

  it("joins a call to its number's conversation once the caller keys the PIN", async () => {
    const { bridge, asked } = world({ callPin: "482913" });
    await (await bridge.receive(request("/sms", sms("+15551112222")))).work;
    const call = callFrom(bridge, CALL);
    const asks = await call("/voice");
    expect(asks).toContain("<Gather input=\"dtmf\" action=\"/voice/pin\" method=\"POST\" numDigits=\"6\"");
    expect(asks).toContain("<Redirect method=\"POST\">/voice/pin</Redirect>");
    expect(await call("/voice/pin", { Digits: "482913" })).toContain("Hola, ¿en qué te ayudo?");
    await call("/voice/heard", { SpeechResult: "¿Qué te dije por mensaje?" });
    expect(askedThread(asked)).toBe("t1");

    const other = callFrom(bridge, `CA${"3".repeat(32)}`);
    await other("/voice");
    expect(await other("/voice/pin")).not.toContain("Ese PIN no es correcto.");
    await other("/voice/heard", { SpeechResult: "hola" });
    expect(askedThread(asked)).toBeUndefined();
  });

  it("gives a forged caller ID a few PIN tries an hour, then treats every call as a stranger's", async () => {
    let clock = 1_800_000_000_000;
    const { bridge, asked } = world({ callPin: "482913", now: () => clock });
    await (await bridge.receive(request("/sms", sms("+15551112222")))).work;
    for (const [i, digits] of ["111111", "222222", "333333"].entries()) {
      expect(await callFrom(bridge, `CA${String(i + 4).repeat(32)}`)("/voice/pin", { Digits: digits })).toContain("Ese PIN no es correcto.");
    }
    const guessed = callFrom(bridge, `CA${"7".repeat(32)}`);
    expect(await guessed("/voice/pin", { Digits: "482913" })).toContain("Ese PIN no es correcto.");
    await guessed("/voice/heard", { SpeechResult: "hola" });
    expect(askedThread(asked)).toBeUndefined();
    clock += 60 * 60_000 + 1;
    const later = callFrom(bridge, `CA${"8".repeat(32)}`);
    expect(await later("/voice/pin", { Digits: "482913" })).not.toContain("Ese PIN no es correcto.");
    await later("/voice/heard", { SpeechResult: "hola" });
    expect(askedThread(asked)).toBe("t1");
  });

  it("rejects a call from a number off the list", async () => {
    const { bridge } = world({ allowedFrom: ["+15551112222"] });
    expect((await bridge.receive(request("/voice", { AccountSid: SID, CallSid: CALL, From: "+15559998888", To: "+15550000000" }))).body).toBe("<Response><Reject/></Response>");
  });

  it("keeps text safe for TwiML and logs", () => {
    expect(xml("a<b>&\"'\u0007c")).toBe("a&lt;b&gt;&amp;&quot;&apos;c");
    expect(masked("whatsapp:+15551112222")).toBe("whatsapp:…2222");
    expect(smsParts("x".repeat(3_100))).toHaveLength(3);
  });
});
