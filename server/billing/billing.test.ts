import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { generateKeyPair, verifyText } from "../../connector/src/signed.ts";
import type { RequestAuth } from "../request-auth.ts";
import { callRoute } from "../routes/call-route.ts";
import { createBillingRoutes } from "../routes/billing.ts";
import { removeTempDir } from "../testing/cleanup.ts";
import { accountsUrl, createBillingClient, DEFAULT_ACCOUNTS_URL } from "./client.ts";
import { BILLING_IDENTITY_FILE, BILLING_KEY_FILE, billingIdentityExists, loadInstallIdentity, type InstallIdentity } from "./identity.ts";
import { keepLicence, startLicenceTimer } from "./licence.ts";
import { createBillingService } from "./service.ts";
import { runAccountTunnel } from "./tunnel-cli.ts";
import { bodyDigest, SIGNATURE_HEADER, signedHeaders, signedText } from "./signing.ts";

const LICENCE_A = "omb1.eyJwbGFuIjoicHJvIn0.c2lnbmF0dXJlLWE";
const LICENCE_B = "omb1.eyJwbGFuIjoibWF4In0.c2lnbmF0dXJlLWI";

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "billing-")); });
afterEach(() => { removeTempDir(dir); vi.useRealTimers(); });

const identity = (): InstallIdentity => ({ installId: "6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b", ...generateKeyPair() });
const mode = (path: string) => statSync(path).mode & 0o777;

type Sent = { url: URL; method: string; headers: Record<string, string>; body: string };

function fakeServer(answers: Record<string, { status?: number; body: unknown }>) {
  const sent: Sent[] = [];
  const fetch = vi.fn(async (input: URL | string, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    sent.push({ url, method, headers: init?.headers as Record<string, string>, body: typeof init?.body === "string" ? init.body : "" });
    const answer = answers[`${method} ${url.pathname}`];
    if (!answer) return new Response(JSON.stringify({ error: "no such route" }), { status: 404 });
    return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200, headers: { "content-type": "application/json" } });
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, sent };
}

describe("request signing", () => {
  it("signs method, path with query, time and the body's digest, and the signature verifies with the public key", () => {
    const id = identity();
    const body = JSON.stringify({ plan: "pro" });
    const headers = signedHeaders(id, "post", "/billing/v1/checkout?x=1", body, 1_700_000_000_000);
    expect(headers["x-unelora-install"]).toBe(id.installId);
    expect(headers["x-unelora-time"]).toBe("1700000000000");
    const text = `POST\n/billing/v1/checkout?x=1\n1700000000000\n${createHash("sha256").update(body).digest("base64url")}`;
    expect(signedText("post", "/billing/v1/checkout?x=1", 1_700_000_000_000, body)).toBe(text);
    expect(verifyText(id.publicKey, text, headers[SIGNATURE_HEADER]!)).toBe(true);
    expect(verifyText(id.publicKey, text.replace("?x=1", "?x=2"), headers[SIGNATURE_HEADER]!)).toBe(false);
    expect(verifyText(id.publicKey, text.replace("POST", "GET"), headers[SIGNATURE_HEADER]!)).toBe(false);
    expect(verifyText(generateKeyPair().publicKey, text, headers[SIGNATURE_HEADER]!)).toBe(false);
  });

  it("hashes an empty body as SHA-256 of the empty string", () => {
    expect(bodyDigest("")).toBe("47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU");
    expect(signedText("GET", "/billing/v1/account", 5, "").endsWith("\n47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU")).toBe(true);
  });
});

describe("install identity", () => {
  it("is made once, sealed, and readable by this user alone", () => {
    expect(billingIdentityExists(dir)).toBe(false);
    const first = loadInstallIdentity(dir);
    expect(first.installId).toMatch(/^[0-9a-f-]{36}$/);
    expect(billingIdentityExists(dir)).toBe(true);
    const again = loadInstallIdentity(dir);
    expect(again).toEqual(first);
    if (process.platform !== "win32") {
      expect(mode(join(dir, BILLING_IDENTITY_FILE))).toBe(0o600);
      expect(mode(join(dir, BILLING_KEY_FILE))).toBe(0o600);
    }
    const sealed = readFileSync(join(dir, BILLING_IDENTITY_FILE));
    expect(sealed.includes(Buffer.from(first.privateKey))).toBe(false);
    expect(sealed.includes(Buffer.from(first.installId))).toBe(false);
    const text = "x";
    const signature = signedHeaders(first, "GET", "/", text, 1)[SIGNATURE_HEADER]!;
    expect(verifyText(first.publicKey, signedText("GET", "/", 1, text), signature)).toBe(true);
  });

  it("never replaces an identity it can't open", () => {
    loadInstallIdentity(dir);
    writeFileSync(join(dir, BILLING_KEY_FILE), `${"0".repeat(64)}\n`);
    expect(() => loadInstallIdentity(dir)).toThrow();
    expect(billingIdentityExists(dir)).toBe(true);
  });
});

describe("licence file", () => {
  const keyFile = () => join(dir, "license.key");

  it("writes a new licence, owner-only, through a temporary file and a rename", async () => {
    writeFileSync(keyFile(), `${LICENCE_A}\n`);
    const before = statSync(keyFile()).ino;
    expect(await keepLicence(dir, LICENCE_B)).toBe("written");
    expect(readFileSync(keyFile(), "utf8")).toBe(`${LICENCE_B}\n`);
    expect(statSync(keyFile()).ino).not.toBe(before);
    if (process.platform !== "win32") expect(mode(keyFile())).toBe(0o600);
    expect(readdirSync(dir).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("leaves the file alone when the licence is the same, absent or not a licence", async () => {
    writeFileSync(keyFile(), `${LICENCE_A}\n`);
    const before = statSync(keyFile());
    expect(await keepLicence(dir, LICENCE_A)).toBe("same");
    expect(await keepLicence(dir, null)).toBe("none");
    expect(await keepLicence(dir, "")).toBe("none");
    expect(await keepLicence(dir, "not a licence\nrm -rf")).toBe("none");
    const after = statSync(keyFile());
    expect([after.ino, after.mtimeMs]).toEqual([before.ino, before.mtimeMs]);
    expect(readFileSync(keyFile(), "utf8")).toBe(`${LICENCE_A}\n`);
  });

  it("writes the first licence where there was none", async () => {
    expect(await keepLicence(dir, LICENCE_A)).toBe("written");
    expect(readFileSync(keyFile(), "utf8")).toBe(`${LICENCE_A}\n`);
  });
});

describe("hourly licence timer", () => {
  it("asks a minute after start and then every hour, only once billing was used, and says an outage once", async () => {
    vi.useFakeTimers();
    let wanted = false;
    let reachable = false;
    const sync = vi.fn(async () => { if (!reachable) throw new Error("offline"); });
    const log = vi.fn();
    const timer = startLicenceTimer({ sync, wanted: () => wanted, log, firstMs: 60_000, intervalMs: 3_600_000 });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sync).not.toHaveBeenCalled();
    wanted = true;
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(sync).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(sync).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalledTimes(1);
    reachable = true;
    await vi.advanceTimersByTimeAsync(3_600_000);
    reachable = false;
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(sync).toHaveBeenCalledTimes(4);
    expect(log).toHaveBeenCalledTimes(2);
    timer.stop();
    await vi.advanceTimersByTimeAsync(3_600_000 * 3);
    expect(sync).toHaveBeenCalledTimes(4);
  });
});

describe("account server client", () => {
  const ACCOUNT = { plan: null, extras: [], credit: null, owner: true };

  it("registers the install once, then signs each request so it verifies with the registered key", async () => {
    const server = fakeServer({ "POST /billing/v1/installs": { body: { ok: true } }, "GET /billing/v1/account": { body: ACCOUNT } });
    const id = identity();
    const client = createBillingClient({ baseUrl: "https://accounts.example", identity: () => id, fetch: server.fetch, now: () => 42 });
    expect(await client.account()).toEqual(ACCOUNT);
    expect(await client.account()).toEqual(ACCOUNT);
    expect(server.sent.map((call) => `${call.method} ${call.url.pathname}`)).toEqual(["POST /billing/v1/installs", "GET /billing/v1/account", "GET /billing/v1/account"]);
    expect(JSON.parse(server.sent[0]!.body)).toEqual({ installId: id.installId, publicKey: id.publicKey });
    const read = server.sent[1]!;
    expect(read.headers["x-unelora-install"]).toBe(id.installId);
    expect(verifyText(id.publicKey, signedText("GET", "/billing/v1/account", 42, ""), read.headers[SIGNATURE_HEADER]!)).toBe(true);
  });

  it("sends this Unelora's version with its signed requests, for the owner panel", async () => {
    const server = fakeServer({ "POST /billing/v1/installs": { body: { ok: true } }, "GET /billing/v1/account": { body: ACCOUNT } });
    const client = createBillingClient({ baseUrl: "https://accounts.example", identity, fetch: server.fetch, version: "0.1.205" });
    await client.account();
    expect(server.sent[1]!.headers["x-unelora-version"]).toBe("0.1.205");
  });

  it("asks for plans without signing", async () => {
    const plans = { currency: "USD", plans: [], extras: { cloudServer: { monthly: 900 }, publication: { monthly: 300 } }, team: { monthly: 1200 }, trialCredit: null };
    const server = fakeServer({ "GET /billing/v1/plans": { body: plans } });
    const client = createBillingClient({ baseUrl: "https://accounts.example", identity: () => { throw new Error("no identity needed"); }, fetch: server.fetch });
    expect(await client.plans()).toEqual({ ...plans, providers: { paypal: true, stripe: false } });
    expect(server.sent[0]!.headers[SIGNATURE_HEADER]).toBeUndefined();
  });

  it("passes on which payment methods the owner switched on", async () => {
    const plans = { currency: "USD", plans: [], extras: { cloudServer: { monthly: 0 }, publication: { monthly: 0 } }, team: { monthly: 0 }, trialCredit: null, providers: { paypal: true, stripe: true } };
    const server = fakeServer({ "GET /billing/v1/plans": { body: plans } });
    const client = createBillingClient({ baseUrl: "https://accounts.example", identity: () => { throw new Error("no identity needed"); }, fetch: server.fetch });
    expect((await client.plans()).providers).toEqual({ paypal: true, stripe: true });
  });

  it("takes a PayPal payment without an invoice link", async () => {
    const id = identity();
    const server = fakeServer({ "POST /billing/v1/installs": { body: { ok: true } }, "GET /billing/v1/invoices": { body: { invoices: [{ id: "TX1", date: "2026-12-11", amount: 2000, currency: "USD", status: "paid" }] } } });
    const client = createBillingClient({ baseUrl: "https://accounts.example", identity: () => id, fetch: server.fetch });
    expect(await client.invoices()).toEqual([{ id: "TX1", date: "2026-12-11", amount: 2000, currency: "USD", status: "paid" }]);
  });

  it("sends newsletter false unless the person ticked it, and refuses a checkout address that is not https", async () => {
    const server = fakeServer({ "POST /billing/v1/installs": { body: { ok: true } }, "POST /billing/v1/checkout": { body: { url: "https://pay.example/c/1" } } });
    const id = identity();
    const client = createBillingClient({ baseUrl: "https://accounts.example", identity: () => id, fetch: server.fetch, now: () => 7 });
    expect(await client.checkout({ plan: "pro", interval: "annual", provider: "paypal" })).toEqual({ url: "https://pay.example/c/1" });
    const checkout = server.sent[1]!;
    expect(JSON.parse(checkout.body)).toEqual({ plan: "pro", interval: "annual", provider: "paypal", newsletter: false });
    expect(verifyText(id.publicKey, signedText("POST", "/billing/v1/checkout", 7, checkout.body), checkout.headers[SIGNATURE_HEADER]!)).toBe(true);
    const bad = fakeServer({ "POST /billing/v1/installs": { body: { ok: true } }, "POST /billing/v1/checkout": { body: { url: "javascript:alert(1)" } } });
    await expect(createBillingClient({ baseUrl: "https://accounts.example", identity: () => id, fetch: bad.fetch }).checkout({ plan: "pro", interval: "monthly", provider: "stripe" })).rejects.toThrow(/not understood/);
  });

  it("reads the account server's address from OMB_ACCOUNTS_URL, https only", () => {
    expect(accountsUrl({})).toBe(DEFAULT_ACCOUNTS_URL);
    expect(accountsUrl({ OMB_ACCOUNTS_URL: "https://accounts.example.test/" })).toBe("https://accounts.example.test");
    expect(accountsUrl({ OMB_ACCOUNTS_URL: "http://accounts.example.test" })).toBe(DEFAULT_ACCOUNTS_URL);
    expect(accountsUrl({ OMB_ACCOUNTS_URL: "http://127.0.0.1:8787" })).toBe("http://127.0.0.1:8787");
  });
});

describe("unelora account-tunnel", () => {
  const TOKEN = "eyJhIjoiYWNjb3VudCIsInQiOiJ0dW5uZWwiLCJzIjoic2VjcmV0In0";
  it("asks with a signed request and prints the secret name and token for the installer, nothing else", async () => {
    const server = fakeServer({ "POST /billing/v1/installs": { body: { ok: true } }, "POST /billing/v1/tunnel": { body: { hostname: "k3x7q2mz9vbw4ntr8cyd5hfa.unelora.com", token: TOKEN } } });
    const out: string[] = [];
    const status = await runAccountTunnel(dir, { env: { OMB_ACCOUNTS_URL: "https://accounts.example" }, fetch: server.fetch, out: (line) => out.push(line), err: () => {} });
    expect(status).toBe(0);
    expect(out).toEqual(["hostname k3x7q2mz9vbw4ntr8cyd5hfa.unelora.com", `token ${TOKEN}`]);
    expect(server.sent[1]!.headers[SIGNATURE_HEADER]).toBeTruthy();
  });

  it("fails with the account server's reason and prints no token when it says no", async () => {
    const server = fakeServer({ "POST /billing/v1/installs": { body: { ok: true } }, "POST /billing/v1/tunnel": { status: 403, body: { error: "this install is suspended" } } });
    const out: string[] = [];
    const err: string[] = [];
    const status = await runAccountTunnel(dir, { env: { OMB_ACCOUNTS_URL: "https://accounts.example" }, fetch: server.fetch, out: (line) => out.push(line), err: (line) => err.push(line) });
    expect(status).toBe(1);
    expect(out).toEqual([]);
    expect(err[0]).toMatch(/suspended/);
  });
});

describe("/api/billing routes", () => {
  const owner: RequestAuth = { kind: "loopback", scopes: ["admin", "client"] };
  const service: RequestAuth = { kind: "loopback", scopes: ["client"], trust: "service" };
  const paired = { kind: "session", via: "bearer", scopes: ["client"], session: {} } as unknown as RequestAuth;

  function routes(answers: Record<string, { status?: number; body: unknown }>) {
    const server = fakeServer({ "POST /billing/v1/installs": { body: { ok: true } }, ...answers });
    const written = vi.fn();
    const billing = createBillingService({ dataDir: dir, env: { OMB_ACCOUNTS_URL: "https://accounts.example" }, fetch: server.fetch, licenceWritten: written });
    return { handler: createBillingRoutes({ billing }), server, written };
  }

  it("answer the owner or an admin only", async () => {
    const { handler, server } = routes({ "GET /billing/v1/account": { body: { plan: null, extras: [], credit: null, owner: true } } });
    for (const auth of [service, paired]) {
      expect(await callRoute(handler, { method: "GET", path: "/api/billing/account", auth })).toMatchObject({ status: 403 });
      expect(await callRoute(handler, { method: "POST", path: "/api/billing/checkout", body: { plan: "pro", interval: "monthly", provider: "paypal" }, auth })).toMatchObject({ status: 403 });
    }
    expect(server.sent).toEqual([]);
    expect(billingIdentityExists(dir)).toBe(false);
    expect(await callRoute(handler, { method: "GET", path: "/api/billing/account", auth: owner })).toMatchObject({ status: 200, body: { plan: null } });
    expect(billingIdentityExists(dir)).toBe(true);
  });

  it("is off where the server is not billed on its own", async () => {
    expect(await callRoute(createBillingRoutes({ billing: null }), { method: "GET", path: "/api/billing/account", auth: owner })).toMatchObject({ status: 404 });
  });

  it("checks out with newsletter false by default", async () => {
    const { handler, server } = routes({ "POST /billing/v1/checkout": { body: { url: "https://pay.example/c/2" } } });
    expect(await callRoute(handler, { method: "POST", path: "/api/billing/checkout", body: { plan: "pro", interval: "monthly", provider: "stripe" }, auth: owner }))
      .toEqual({ status: 200, body: { url: "https://pay.example/c/2" } });
    expect(JSON.parse(server.sent.at(-1)!.body)).toMatchObject({ newsletter: false });
    expect(await callRoute(handler, { method: "POST", path: "/api/billing/checkout", body: { plan: "pro", interval: "weekly", provider: "stripe" }, auth: owner })).toMatchObject({ status: 400 });
  });

  it("says when the account server can't be reached, and passes on a 402 for an extra without a plan", async () => {
    const offline = createBillingRoutes({ billing: createBillingService({ dataDir: dir, fetch: (async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch, licenceWritten: () => {} }) });
    expect(await callRoute(offline, { method: "GET", path: "/api/billing/plans", auth: owner })).toMatchObject({ status: 502, body: { reason: "unreachable" } });
    const { handler } = routes({ "POST /billing/v1/extras": { status: 402, body: { error: "No active plan" } } });
    expect(await callRoute(handler, { method: "POST", path: "/api/billing/extras", body: { kind: "publication" }, auth: owner })).toEqual({ status: 402, body: { error: "No active plan", reason: "no_plan" } });
  });

  it("never passes on the account server's 401 as the app's own", async () => {
    const { handler } = routes({ "GET /billing/v1/invoices": { status: 401, body: { error: "unknown install" } } });
    expect(await callRoute(handler, { method: "GET", path: "/api/billing/invoices", auth: owner })).toMatchObject({ status: 422, body: { reason: "refused" } });
  });

  it("fetches the licence on demand and re-reads it only when it changed", async () => {
    const { handler, written } = routes({ "GET /billing/v1/licence": { body: { licence: LICENCE_A } } });
    expect(await callRoute(handler, { method: "POST", path: "/api/billing/licence", auth: owner })).toEqual({ status: 200, body: { licence: "written" } });
    expect(await callRoute(handler, { method: "POST", path: "/api/billing/licence", auth: owner })).toEqual({ status: 200, body: { licence: "same" } });
    expect(written).toHaveBeenCalledTimes(1);
    expect(readFileSync(join(dir, "license.key"), "utf8")).toBe(`${LICENCE_A}\n`);
  });
});
