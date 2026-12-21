import { createVerify, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { PHONE_ACTIVITY_RELAY_PATH, PHONE_PUSH_RELAY_PATHS, PUSH_RELAY_ERRORS } from "../shared/phone-push.ts";
import {
  APNS_BUNDLE_DEFAULT,
  apnsAlertPayload,
  apnsProviderToken,
  directApnsAccess,
  directApnsRelay,
  type ApnsTransport,
  type DirectApnsAccess,
} from "./phone-push-apns.ts";

const TOKEN = "ab".repeat(32);
const NOTIFICATION = { kind: "approval", title: "Coordinador te necesita", botId: "bot-1", botName: "Coordinador", threadId: "thread-1" };
const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const PEM = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "omb-apns-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function keyFile(contents = PEM, name = "AuthKey_ABCDE12345.p8"): string {
  const file = join(dir, name);
  writeFileSync(file, contents);
  return file;
}

function env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return { OMB_APNS_KEY_FILE: keyFile(), OMB_APNS_KEY_ID: "ABCDE12345", OMB_APNS_TEAM_ID: "TEAM123456", ...extra };
}

function access(): DirectApnsAccess {
  const found = directApnsAccess(env());
  if (!found) throw new Error("no access");
  return found;
}

function fakeApple(answers: Array<{ status: number; reason?: string } | "unreachable"> = []) {
  const calls: Array<{ host: string; path: string; headers: Record<string, string>; body: unknown }> = [];
  const transport: ApnsTransport = async (host, path, headers, body) => {
    calls.push({ host, path, headers, body: JSON.parse(body) });
    const answer = answers.shift() ?? { status: 200 };
    if (answer === "unreachable") throw new Error("connect ECONNREFUSED");
    return { status: answer.status, body: answer.reason ? JSON.stringify({ reason: answer.reason }) : "" };
  };
  return { calls, transport };
}

describe("directApnsAccess", () => {
  it("reads the key file and ids, with the app's bundle id and both environments by default", () => {
    const found = access();
    expect(found.apns).toMatchObject({ keyId: "ABCDE12345", teamId: "TEAM123456", bundleId: APNS_BUNDLE_DEFAULT });
    expect([...found.apns.environments].sort()).toEqual(["production", "sandbox"]);
  });

  it("is off without every setting, with a malformed id or with a file that is not a PKCS #8 key", () => {
    expect(directApnsAccess({})).toBeNull();
    expect(directApnsAccess(env({ OMB_APNS_KEY_ID: "short" }))).toBeNull();
    expect(directApnsAccess(env({ OMB_APNS_KEY_FILE: join(dir, "missing.p8") }))).toBeNull();
    expect(directApnsAccess(env({ OMB_APNS_KEY_FILE: keyFile("not a key", "broken.p8") }))).toBeNull();
  });

  it("takes a bundle id and a list of environments", () => {
    const found = directApnsAccess(env({ OMB_APNS_BUNDLE_ID: "com.example.app", OMB_APNS_ENVIRONMENTS: "production" }));
    expect(found?.apns.bundleId).toBe("com.example.app");
    expect([...(found?.apns.environments ?? [])]).toEqual(["production"]);
    expect(directApnsAccess(env({ OMB_APNS_ENVIRONMENTS: "staging" }))).toBeNull();
  });
});

describe("apnsProviderToken", () => {
  it("is an ES256 JWT with the key id and team, signed by the key, and the same within its window", () => {
    const config = access().apns;
    const jwt = apnsProviderToken(config, 1_000_000);
    const [header, claims, signature] = jwt.split(".");
    expect(JSON.parse(Buffer.from(header, "base64url").toString())).toEqual({ alg: "ES256", kid: "ABCDE12345" });
    expect(JSON.parse(Buffer.from(claims, "base64url").toString())).toMatchObject({ iss: "TEAM123456" });
    const verify = createVerify("SHA256");
    verify.update(`${header}.${claims}`);
    expect(verify.verify({ key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url"))).toBe(true);
    expect(apnsProviderToken(config, 1_000_000 + 60_000)).toBe(jwt);
  });
});

describe("apnsAlertPayload", () => {
  it("carries the title, the thread and the ids the app opens, never more", () => {
    const payload = apnsAlertPayload({ v: 1, token: TOKEN, pairing: "pairing-1", notification: NOTIFICATION });
    expect(payload.aps).toMatchObject({ alert: { title: NOTIFICATION.title }, "thread-id": "thread-1", category: "UNELORA_APPROVAL", "interruption-level": "time-sensitive" });
    expect(payload.body).toEqual({ v: 1, kind: "approval", botId: "bot-1", botName: "Coordinador", threadId: "thread-1", pairing: "pairing-1" });
    expect(payload.omb).toEqual(payload.body);
  });

  it("is an ordinary update for a finished reply", () => {
    const payload = apnsAlertPayload({ v: 1, token: TOKEN, notification: { ...NOTIFICATION, kind: "done" } });
    expect(payload.aps).toMatchObject({ category: "UNELORA_UPDATE", "interruption-level": "active" });
  });
});

describe("directApnsRelay", () => {
  const send = (extra: Record<string, unknown> = {}) => ({ v: 1, token: TOKEN, collapseId: "unelora.thread-1.4", notification: NOTIFICATION, ...extra });

  it("takes register and unregister itself: the phone's registration already lives on this server", async () => {
    const apple = fakeApple();
    expect(await directApnsRelay(access(), PHONE_PUSH_RELAY_PATHS.register, { token: TOKEN, environment: "sandbox" }, apple.transport)).toEqual({ status: 200 });
    expect(await directApnsRelay(access(), PHONE_PUSH_RELAY_PATHS.unregister, { token: TOKEN }, apple.transport)).toEqual({ status: 200 });
    expect(apple.calls).toHaveLength(0);
  });

  it("sends an alert to the device's environment with the topic, type, priority and collapse id", async () => {
    const apple = fakeApple();
    const answer = await directApnsRelay(access(), PHONE_PUSH_RELAY_PATHS.send, send(), apple.transport, () => "sandbox");
    expect(answer).toEqual({ status: 200 });
    expect(apple.calls).toHaveLength(1);
    const [call] = apple.calls;
    expect(call.host).toBe("https://api.sandbox.push.apple.com");
    expect(call.path).toBe(`/3/device/${TOKEN}`);
    expect(call.headers).toMatchObject({ "apns-topic": APNS_BUNDLE_DEFAULT, "apns-push-type": "alert", "apns-priority": "10", "apns-collapse-id": "unelora.thread-1.4" });
    expect(call.headers.authorization).toMatch(/^bearer [\w-]+\.[\w-]+\.[\w-]+$/);
    expect(call.body).toMatchObject({ aps: { alert: { title: NOTIFICATION.title } } });
  });

  it("goes to production when the device's environment is not known", async () => {
    const apple = fakeApple();
    await directApnsRelay(access(), PHONE_PUSH_RELAY_PATHS.send, send(), apple.transport);
    expect(apple.calls[0].host).toBe("https://api.push.apple.com");
  });

  it("says a token Apple no longer takes is unregistered, so the server forgets it", async () => {
    for (const answer of [{ status: 410, reason: "Unregistered" }, { status: 400, reason: "BadDeviceToken" }, { status: 400, reason: "DeviceTokenNotForTopic" }]) {
      const apple = fakeApple([answer]);
      expect(await directApnsRelay(access(), PHONE_PUSH_RELAY_PATHS.send, send(), apple.transport)).toEqual({ status: 410, code: PUSH_RELAY_ERRORS.unregistered });
    }
  });

  it("asks for a pause when Apple refuses the key, and a retry when Apple fails or cannot be reached", async () => {
    expect(await directApnsRelay(access(), PHONE_PUSH_RELAY_PATHS.send, send(), fakeApple([{ status: 403, reason: "InvalidProviderToken" }]).transport))
      .toEqual({ status: 503, code: PUSH_RELAY_ERRORS.unavailable });
    expect(await directApnsRelay(access(), PHONE_PUSH_RELAY_PATHS.send, send(), fakeApple([{ status: 429, reason: "TooManyRequests" }]).transport)).toEqual({ status: 429 });
    expect(await directApnsRelay(access(), PHONE_PUSH_RELAY_PATHS.send, send(), fakeApple([{ status: 503 }]).transport)).toEqual({ status: 503 });
    expect(await directApnsRelay(access(), PHONE_PUSH_RELAY_PATHS.send, send(), fakeApple(["unreachable"]).transport)).toBeNull();
  });

  it("refuses a send whose token or notification is not one it can deliver, without calling Apple", async () => {
    const apple = fakeApple();
    expect(await directApnsRelay(access(), PHONE_PUSH_RELAY_PATHS.send, send({ token: "not-hex" }), apple.transport)).toEqual({ status: 400 });
    expect(await directApnsRelay(access(), PHONE_PUSH_RELAY_PATHS.send, send({ notification: { kind: "approval" } }), apple.transport)).toEqual({ status: 400 });
    expect(apple.calls).toHaveLength(0);
  });

  it("does not carry Live Activity updates, without pausing alerts", async () => {
    const apple = fakeApple();
    expect(await directApnsRelay(access(), PHONE_ACTIVITY_RELAY_PATH, {}, apple.transport)).toEqual({ status: 501 });
    expect(apple.calls).toHaveLength(0);
  });
});
