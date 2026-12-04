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

function world(options: { allowedFrom?: string[] | null; perHour?: number; botReply?: string; language?: string } = {}) {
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
    perHour: options.perHour ?? 30, language: options.language ?? "es-US", greeting: "Hola, ¿en qué te ayudo?",
    botUrl: "https://a.example/hooks/api/bots/b1/messages", botKey: "k".repeat(32), stateFile: join(folder, "threads.json"), port: 0,
  };
  return { bridge: new TwilioBridge(config, { fetchImpl, log: () => {}, readEveryMs: 1 }), sent, asked };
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
