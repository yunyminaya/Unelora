import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";

import { createOidcSignIn, readOidcSettings } from "./oidc-sign-in.ts";

const ISSUER = "https://login.example.com/tenant";
const REDIRECT = "https://unelora.example.com/api/auth/oidc/callback";
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const stranger = generateKeyPairSync("rsa", { modulusLength: 2048 });

function jwt(claims: Record<string, unknown>, key = privateKey, kid = "k1"): string {
  const head = Buffer.from(JSON.stringify({ alg: "RS256", kid })).toString("base64url");
  const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return `${head}.${body}.${sign("RSA-SHA256", Buffer.from(`${head}.${body}`), key).toString("base64url")}`;
}

function provider(idToken: (nonce: string) => string, discovery: Record<string, unknown> = {}) {
  let nonce = "";
  const seen: { token?: URLSearchParams; auth?: string } = {};
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === `${ISSUER}/.well-known/openid-configuration`) {
      return Response.json({ issuer: ISSUER, authorization_endpoint: `${ISSUER}/authorize`, token_endpoint: `${ISSUER}/token`, jwks_uri: `${ISSUER}/keys`, ...discovery });
    }
    if (url === `${ISSUER}/keys`) return Response.json({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "k1", use: "sig" }] });
    if (url === `${ISSUER}/token`) {
      seen.token = new URLSearchParams(String(init?.body));
      seen.auth = String((init?.headers as Record<string, string> | undefined)?.authorization);
      return Response.json({ id_token: idToken(nonce) });
    }
    return new Response("no", { status: 404 });
  }) as typeof fetch;
  const oidc = createOidcSignIn({
    settings: { issuer: ISSUER, clientId: "client-1", clientSecret: "fixture-secret", name: "Okta" },
    allow: () => ({ admins: ["boss@acme.test"], members: ["@acme.test"] }),
    fetchImpl,
  });
  async function begin() {
    const started = await oidc.start(REDIRECT);
    const url = new URL(started.url);
    nonce = url.searchParams.get("nonce")!;
    return { started, url, state: url.searchParams.get("state")! };
  }
  return { oidc, begin, seen };
}

const now = () => Math.floor(Date.now() / 1000);
const good = (nonce: string, extra: Record<string, unknown> = {}) =>
  jwt({ iss: ISSUER, aud: "client-1", sub: "user-7", exp: now() + 300, iat: now(), nonce, email: "Ada@Acme.test", email_verified: true, ...extra });

describe("company sign-in", () => {
  it("reads its settings only with an https issuer", () => {
    expect(readOidcSettings({})).toBeNull();
    expect(readOidcSettings({ OMB_OIDC_ISSUER: `${ISSUER}/`, OMB_OIDC_CLIENT_ID: "c", OMB_OIDC_CLIENT_SECRET: "s", OMB_OIDC_NAME: "Okta" })).toEqual({ issuer: ISSUER, clientId: "c", clientSecret: "s", name: "Okta" });
    expect(() => readOidcSettings({ OMB_OIDC_ISSUER: "http://login.example.com", OMB_OIDC_CLIENT_ID: "c", OMB_OIDC_CLIENT_SECRET: "s" })).toThrow(/https/);
  });

  it("signs in a person on the list with PKCE, at the level the list gives", async () => {
    const { oidc, begin, seen } = provider((nonce) => good(nonce));
    const { started, url, state } = await begin();
    expect(url.origin + url.pathname).toBe(`${ISSUER}/authorize`);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("redirect_uri")).toBe(REDIRECT);
    const result = await oidc.finish({ state, code: "c0de", browser: started.browser, redirectUri: REDIRECT });
    expect(result).toMatchObject({ ok: true, email: "ada@acme.test", scopes: ["client"] });
    expect(seen.token?.get("code_verifier")).toMatch(/^[\w-]{43}$/);
    expect(seen.auth).toBe(`Basic ${Buffer.from("client-1:fixture-secret").toString("base64")}`);
    expect(JSON.stringify(result)).not.toContain("user-7");
  });

  it("refuses a sign-in finished in another browser, or twice", async () => {
    const { oidc, begin } = provider((nonce) => good(nonce));
    const { started, state } = await begin();
    expect(await oidc.finish({ state, code: "c", browser: "someone-else", redirectUri: REDIRECT })).toMatchObject({ ok: false, status: 400 });
    expect(await oidc.finish({ state, code: "c", browser: started.browser, redirectUri: REDIRECT })).toMatchObject({ ok: false, status: 400 });
  });

  it.each([
    ["another nonce", (n: string) => good(`${n}x`)],
    ["another audience", (n: string) => good(n, { aud: "client-2" })],
    ["another issuer", (n: string) => good(n, { iss: "https://evil.example.com" })],
    ["an expired token", (n: string) => good(n, { exp: now() - 600 })],
    ["a stranger's signature", (n: string) => jwt({ iss: ISSUER, aud: "client-1", sub: "u", exp: now() + 300, nonce: n, email: "ada@acme.test", email_verified: true }, stranger.privateKey)],
    ["no signature", (n: string) => `${good(n).split(".").slice(0, 2).join(".")}.`],
  ])("refuses %s", async (_name, token) => {
    const { oidc, begin } = provider(token);
    const { started, state } = await begin();
    expect(await oidc.finish({ state, code: "c", browser: started.browser, redirectUri: REDIRECT })).toMatchObject({ ok: false, status: 401 });
  });

  it("refuses an email the provider did not vouch for, and one not on the list", async () => {
    for (const [token, status] of [[(n: string) => good(n, { email_verified: false }), 403], [(n: string) => good(n, { email_verified: undefined }), 403], [(n: string) => good(n, { email: "eve@other.test" }), 403]] as const) {
      const { oidc, begin } = provider(token);
      const { started, state } = await begin();
      expect(await oidc.finish({ state, code: "c", browser: started.browser, redirectUri: REDIRECT })).toMatchObject({ ok: false, status });
    }
    const { oidc, begin } = provider((n) => good(n, { email: "boss@acme.test", email_verified: undefined, xms_edov: true }));
    const { started, state } = await begin();
    expect(await oidc.finish({ state, code: "c", browser: started.browser, redirectUri: REDIRECT })).toMatchObject({ ok: true, scopes: ["admin", "client"] });
  });

  it("keeps the newest sign-ins when strangers open many, so they cannot lock people out", async () => {
    const { oidc, begin } = provider((nonce) => good(nonce));
    const mine = await begin();
    for (let i = 0; i < 1_000; i++) await oidc.start(REDIRECT);
    expect(await oidc.finish({ state: mine.state, code: "c", browser: mine.started.browser, redirectUri: REDIRECT })).toMatchObject({ ok: false, status: 400 });
    const late = await begin();
    expect(await oidc.finish({ state: late.state, code: "c", browser: late.started.browser, redirectUri: REDIRECT })).toMatchObject({ ok: true });
  });

  it("refuses a token whose algorithm does not match its key", async () => {
    const { oidc, begin } = provider((n) => {
      const [, body, sig] = good(n).split(".");
      return `${Buffer.from(JSON.stringify({ alg: "ES256", kid: "k1" })).toString("base64url")}.${body}.${sig}`;
    });
    const { started, state } = await begin();
    expect(await oidc.finish({ state, code: "c", browser: started.browser, redirectUri: REDIRECT })).toMatchObject({ ok: false, status: 401 });
  });

  it("refuses a provider whose discovery names another issuer or a plain-http endpoint", async () => {
    await expect(provider(good, { issuer: "https://evil.example.com" }).begin()).rejects.toThrow(/issuer/);
    await expect(provider(good, { token_endpoint: "http://login.example.com/token" }).begin()).rejects.toThrow(/https/);
  });
});
