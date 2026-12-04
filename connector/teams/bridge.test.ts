import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { TeamsBridge, TokenCheck, askedOf, readConfig, trustedServiceUrl, type Activity, type TeamsConfig } from "./bridge.ts";

const APP = "11111111-2222-3333-4444-555555555555";
const ALICE = "aaaaaaaa-0000-0000-0000-000000000001";
const SERVICE = "https://smba.trafficmanager.net/amer/";
const closers: Array<() => void> = [];
afterEach(() => { for (const close of closers.splice(0)) close(); });

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
const JWKS = { keys: [{ ...publicKey.export({ format: "jwk" }), kid: "k1", endorsements: ["msteams"] }] };

function token(claims: Record<string, unknown> = {}, key: KeyObject = privateKey, kid = "k1"): string {
  const enc = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const head = enc({ alg: "RS256", kid, typ: "JWT" });
  const body = enc({ iss: "https://api.botframework.com", aud: APP, exp: Math.floor(Date.now() / 1000) + 600, nbf: Math.floor(Date.now() / 1000) - 10, serviceurl: SERVICE, ...claims });
  return `Bearer ${head}.${body}.${sign("RSA-SHA256", Buffer.from(`${head}.${body}`), key).toString("base64url")}`;
}

const message = (text: string, more: Partial<Activity> = {}): Activity => ({
  type: "message", id: "a1", channelId: "msteams", serviceUrl: SERVICE, text,
  from: { id: "29:x", aadObjectId: ALICE }, conversation: { id: "19:c1" }, recipient: { id: "28:bot", name: "Unelora" }, ...more,
});

function fakeMicrosoft(botAnswers: Array<{ status: number; body: unknown }>) {
  const replies: Array<{ url: string; auth: string | null; body: any }> = [], asked: any[] = [], signIns: string[] = [];
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "https://login.botframework.com/v1/.well-known/openidconfiguration") return Response.json({ jwks_uri: "https://login.botframework.com/v1/.well-known/keys" });
    if (url === "https://login.botframework.com/v1/.well-known/keys") return Response.json(JWKS);
    if (url.startsWith("https://login.microsoftonline.com/")) { signIns.push(String(init?.body)); return Response.json({ access_token: "bot-token", expires_in: 3600 }); }
    if (url.startsWith("https://smba.trafficmanager.net/")) { replies.push({ url, auth: new Headers(init?.headers).get("authorization"), body: JSON.parse(String(init?.body)) }); return new Response(null, { status: 201 }); }
    if (url.includes("/hooks/api/bots/")) { asked.push(init?.body ? JSON.parse(String(init.body)) : { read: url }); const next = botAnswers.shift() ?? { status: 500, body: {} }; return Response.json(next.body, { status: next.status }); }
    throw new Error(`unexpected ${url}`);
  }) as typeof fetch;
  const folder = mkdtempSync(join(tmpdir(), "teams-bridge-"));
  closers.push(() => rmSync(folder, { recursive: true, force: true }));
  const config: TeamsConfig = { appId: APP, appPassword: "fixture-secret", tenant: "botframework.com", users: [ALICE], botUrl: "https://a.example/hooks/api/bots/b1/messages", botKey: "k".repeat(32), stateFile: join(folder, "threads.json"), port: 0 };
  return { replies, asked, signIns, fetchImpl, config };
}

async function post(port: number, body: unknown, authorization?: string) {
  return fetch(`http://127.0.0.1:${port}/api/messages`, { method: "POST", headers: { "content-type": "application/json", ...(authorization ? { authorization } : {}) }, body: JSON.stringify(body) });
}

describe("settings", () => {
  const ENV = { TEAMS_APP_ID: APP, TEAMS_APP_PASSWORD: "fixture-secret", TEAMS_ALLOWED_USERS: `${ALICE}, AAAAAAAA-0000-0000-0000-000000000002`, UNELORA_BOT_URL: "https://a.example/hooks/api/bots/b1/messages", UNELORA_BOT_KEY: "k".repeat(32), UNELORA_TEAMS_STATE: "/tmp/t.json" };
  it("needs every value and people by their Entra object id", () => {
    expect(readConfig(ENV)).toMatchObject({ tenant: "botframework.com", port: 3978, users: [ALICE, "aaaaaaaa-0000-0000-0000-000000000002"] });
    expect(() => readConfig({ ...ENV, TEAMS_ALLOWED_USERS: "alice@example.com" })).toThrow("TEAMS_ALLOWED_USERS");
    expect(() => readConfig({ ...ENV, UNELORA_BOT_URL: "http://a.example/hooks/api/bots/b1/messages" })).toThrow("HTTPS");
    expect(() => readConfig({ ...ENV, TEAMS_APP_PASSWORD: "" })).toThrow("TEAMS_APP_PASSWORD");
  });
  it("never repeats a secret in an error", () => {
    try { readConfig({ ...ENV, TEAMS_APP_ID: "fixture-secret-id" }); } catch (error) { expect(String(error)).not.toContain("fixture-secret"); }
  });
});

describe("which activities are for the bot", () => {
  it("takes messages from Teams people on the list, without the mention", () => {
    expect(askedOf(message("<at>Unelora</at> what ships Friday?", { entities: [{ type: "mention", text: "<at>Unelora</at>", mentioned: { id: "28:bot" } }] }), [ALICE])).toEqual({ conversation: "19:c1", text: "what ships Friday?", user: ALICE });
    expect(askedOf(message("hi", { from: { aadObjectId: "bbbbbbbb-0000-0000-0000-000000000009" } }), [ALICE])).toBeNull();
    expect(askedOf(message("hi", { channelId: "webchat" }), [ALICE])).toBeNull();
    expect(askedOf(message("hi", { type: "conversationUpdate" }), [ALICE])).toBeNull();
    expect(askedOf(message("   "), [ALICE])).toBeNull();
  });
  it("sends the bot's token only to Bot Framework hosts over HTTPS", () => {
    expect(trustedServiceUrl(SERVICE)?.hostname).toBe("smba.trafficmanager.net");
    for (const bad of ["http://smba.trafficmanager.net/", "https://evil.example/", "https://trafficmanager.net.evil.example/", "https://u:p@smba.trafficmanager.net/", "nonsense", undefined]) expect(trustedServiceUrl(bad)).toBeNull();
  });
});

describe("Microsoft's token", () => {
  const check = () => new TokenCheck(APP, { fetchImpl: fakeMicrosoft([]).fetchImpl });
  it("is accepted only when Microsoft signed it for this bot and this service URL", async () => {
    expect(await check().valid(token(), SERVICE)).toBe(true);
    expect(await check().valid(token({}, other.privateKey), SERVICE)).toBe(false);
    expect(await check().valid(token({ aud: "someone-else" }), SERVICE)).toBe(false);
    expect(await check().valid(token({ iss: "https://evil.example" }), SERVICE)).toBe(false);
    expect(await check().valid(token({ exp: Math.floor(Date.now() / 1000) - 3600 }), SERVICE)).toBe(false);
    expect(await check().valid(token({ serviceurl: "https://smba.trafficmanager.net/emea/" }), SERVICE)).toBe(false);
    expect(await check().valid(token({}, privateKey, "unknown"), SERVICE)).toBe(false);
    expect(await check().valid(undefined, SERVICE)).toBe(false);
    expect(await check().valid("Bearer not.a.jwt", SERVICE)).toBe(false);
  });
});

describe("a conversation", () => {
  it("answers a checked message in its Teams conversation with the bot's own sign-in", async () => {
    const ms = fakeMicrosoft([{ status: 200, body: { reply: "On Friday: the new app.", thread: "t1" } }]);
    const bridge = new TeamsBridge(ms.config, { fetchImpl: ms.fetchImpl, log: () => {}, readEveryMs: 5 });
    const server = bridge.listen();
    closers.push(() => server.close());
    await new Promise((resolve) => server.once("listening", resolve));
    const port = (server.address() as AddressInfo).port;

    expect((await post(port, message("what ships?"))).status).toBe(401);
    expect((await post(port, message("what ships?"), token({}, other.privateKey))).status).toBe(401);
    expect((await post(port, message("what ships?", { serviceUrl: "https://evil.example/" }), token({ serviceurl: "https://evil.example/" }))).status).toBe(401);
    expect(ms.asked).toEqual([]);

    expect((await post(port, message("what ships?"), token())).status).toBe(200);
    await expect.poll(() => ms.replies.length).toBe(1);
    expect(ms.asked[0]).toEqual({ message: "what ships?" });
    expect(ms.replies[0]).toMatchObject({ url: "https://smba.trafficmanager.net/amer/v3/conversations/19%3Ac1/activities/a1", auth: "Bearer bot-token", body: { type: "message", text: "On Friday: the new app.", textFormat: "plain", replyToId: "a1" } });
    expect(ms.signIns[0]).toContain("scope=https%3A%2F%2Fapi.botframework.com%2F.default");

    expect((await post(port, message("what ships?"), token())).status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(ms.replies).toHaveLength(1);
  });
});
