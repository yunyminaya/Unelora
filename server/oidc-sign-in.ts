import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify, type webcrypto } from "node:crypto";

import { allowedScopes, type SignInAllowList } from "./account-signin.ts";
import type { Scope } from "./sessions.ts";

/** Company sign-in through an OpenID Connect provider (Entra ID, Okta, Google Workspace, Keycloak…): authorization code
 * with PKCE, a confidential client, and the same allow-list as email sign-in deciding who gets in and at what level. */
export interface OidcSettings {
  issuer: string;
  clientId: string;
  clientSecret: string;
  /** The provider's button label, such as "Microsoft" or "Okta". */
  name: string;
}

export function readOidcSettings(env: NodeJS.ProcessEnv): OidcSettings | null {
  const issuer = env.OMB_OIDC_ISSUER?.trim().replace(/\/+$/, "");
  const clientId = env.OMB_OIDC_CLIENT_ID?.trim();
  const clientSecret = env.OMB_OIDC_CLIENT_SECRET?.trim();
  if (!issuer || !clientId || !clientSecret) return null;
  if (!secureUrl(issuer)) throw new Error("OMB_OIDC_ISSUER must be an https address");
  return { issuer, clientId, clientSecret, name: env.OMB_OIDC_NAME?.trim().slice(0, 40) || "SSO" };
}

function secureUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

type Discovery = { issuer: string; authorization_endpoint: string; token_endpoint: string; jwks_uri: string };
type Jwk = webcrypto.JsonWebKey & { kid?: string; use?: string };
type Pending = { verifier: string; nonce: string; browser: string; expiresAt: number };

export type OidcFailure = { ok: false; status: number; error: string };
export type OidcResult = { ok: true; email: string; userId: string; scopes: Scope[] } | OidcFailure;

const PENDING_MS = 10 * 60_000;
const MAX_PENDING = 1_000;
const CLOCK_SKEW_S = 120;

const b64url = (bytes: Buffer) => bytes.toString("base64url");
const sha256 = (value: string) => createHash("sha256").update(value).digest();

function sameText(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function createOidcSignIn(options: {
  settings: OidcSettings;
  allow: () => SignInAllowList;
  fetchImpl?: typeof fetch;
  now?: () => number;
  /** The only email domains this provider may vouch for. Absent: any. */
  domains?: readonly string[];
}) {
  const { settings } = options;
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  const pending = new Map<string, Pending>();
  let discovery: { value: Discovery; at: number } | null = null;
  let keys: { value: Jwk[]; at: number } | null = null;

  async function getJson(url: string, init?: RequestInit): Promise<Record<string, unknown>> {
    const response = await fetchImpl(url, { ...init, redirect: "error", signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error(`${new URL(url).host} answered ${response.status}`);
    return (await response.json()) as Record<string, unknown>;
  }

  async function provider(): Promise<Discovery> {
    if (discovery && now() - discovery.at < 3_600_000) return discovery.value;
    const body = await getJson(`${settings.issuer}/.well-known/openid-configuration`);
    const value = body as unknown as Discovery;
    if (value.issuer !== settings.issuer) throw new Error("the provider names a different issuer");
    for (const url of [value.authorization_endpoint, value.token_endpoint, value.jwks_uri]) {
      if (typeof url !== "string" || !secureUrl(url)) throw new Error("the provider's endpoints must be https addresses");
    }
    discovery = { value, at: now() };
    return value;
  }

  async function signingKeys(refresh: boolean): Promise<Jwk[]> {
    if (!refresh && keys && now() - keys.at < 3_600_000) return keys.value;
    const body = await getJson((await provider()).jwks_uri);
    const value = Array.isArray(body.keys) ? (body.keys as Jwk[]) : [];
    keys = { value, at: now() };
    return value;
  }

  function prune() {
    const at = now();
    for (const [state, entry] of pending) if (entry.expiresAt <= at) pending.delete(state);
  }

  return {
    name: settings.name,

    /** The provider's sign-in page for this browser, and the value its cookie must carry back. */
    async start(redirectUri: string): Promise<{ url: string; browser: string }> {
      prune();
      if (pending.size >= MAX_PENDING) pending.delete(pending.keys().next().value!);
      const endpoints = await provider();
      const state = b64url(randomBytes(32));
      const verifier = b64url(randomBytes(32));
      const nonce = b64url(randomBytes(32));
      const browser = b64url(randomBytes(32));
      pending.set(state, { verifier, nonce, browser, expiresAt: now() + PENDING_MS });
      const url = new URL(endpoints.authorization_endpoint);
      url.search = new URLSearchParams({
        response_type: "code", client_id: settings.clientId, redirect_uri: redirectUri, scope: "openid email profile",
        state, nonce, code_challenge: b64url(sha256(verifier)), code_challenge_method: "S256",
      }).toString();
      return { url: url.toString(), browser };
    },

    async finish(input: { state: string; code: string; browser: string; redirectUri: string }): Promise<OidcResult> {
      prune();
      const entry = pending.get(input.state);
      pending.delete(input.state);
      if (!entry || !input.browser || !sameText(entry.browser, input.browser)) {
        return { ok: false, status: 400, error: "this sign-in was not started in this browser, or it expired" };
      }
      if (!input.code) return { ok: false, status: 400, error: "the provider sent no code" };
      const endpoints = await provider();
      const token = await getJson(endpoints.token_endpoint, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", authorization: `Basic ${Buffer.from(`${encodeURIComponent(settings.clientId)}:${encodeURIComponent(settings.clientSecret)}`).toString("base64")}` },
        body: new URLSearchParams({ grant_type: "authorization_code", code: input.code, redirect_uri: input.redirectUri, code_verifier: entry.verifier }),
      });
      const claims = typeof token.id_token === "string" ? await this.verifyIdToken(token.id_token, entry.nonce) : null;
      if (!claims) return { ok: false, status: 401, error: "the provider's identity token did not check out" };
      const email = typeof claims.email === "string" ? claims.email.trim().toLowerCase() : "";
      if (!email || !emailVouched(claims)) {
        return { ok: false, status: 403, error: "the provider did not vouch for an email address" };
      }
      const domain = email.split("@").length === 2 ? email.slice(email.indexOf("@") + 1) : "";
      if (options.domains && !options.domains.includes(domain)) return { ok: false, status: 403, error: `${settings.name} can't vouch for ${domain} addresses` };
      const scopes = allowedScopes(email, options.allow());
      if (!scopes) return { ok: false, status: 403, error: `${email} is not on this server's sign-in list` };
      return { ok: true, email, userId: `oidc:${createHash("sha256").update(`${settings.issuer}\n${String(claims.sub)}`).digest("hex").slice(0, 32)}`, scopes };
    },

    async verifyIdToken(idToken: string, nonce: string): Promise<Record<string, unknown> | null> {
      const parts = idToken.split(".");
      if (parts.length !== 3) return null;
      let header: { alg?: string; kid?: string };
      let claims: Record<string, unknown>;
      try {
        header = JSON.parse(Buffer.from(parts[0]!, "base64url").toString("utf8"));
        claims = JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8"));
      } catch {
        return null;
      }
      const algorithm = header.alg === "RS256" ? "RSA-SHA256" : header.alg === "ES256" ? "SHA256" : null;
      if (!algorithm) return null;
      let jwk = (await signingKeys(false)).find((key) => key.kid === header.kid);
      if (!jwk) jwk = (await signingKeys(true)).find((key) => key.kid === header.kid);
      if (!jwk || (jwk.use && jwk.use !== "sig")) return null;
      if ((header.alg === "RS256" && jwk.kty !== "RSA") || (header.alg === "ES256" && (jwk.kty !== "EC" || jwk.crv !== "P-256"))) return null;
      let signed = false;
      try {
        signed = verify(algorithm, Buffer.from(`${parts[0]}.${parts[1]}`), {
        key: createPublicKey({ key: jwk, format: "jwk" }), ...(header.alg === "ES256" ? { dsaEncoding: "ieee-p1363" as const } : {}),
      }, Buffer.from(parts[2]!, "base64url"));
      } catch {
        return null;
      }
      if (!signed) return null;
      const seconds = now() / 1000;
      const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
      if (claims.iss !== settings.issuer || !audience.includes(settings.clientId)) return null;
      if (audience.length > 1 && claims.azp !== settings.clientId) return null;
      if (typeof claims.exp !== "number" || claims.exp + CLOCK_SKEW_S < seconds) return null;
      if (typeof claims.iat === "number" && claims.iat - CLOCK_SKEW_S > seconds) return null;
      if (typeof claims.nonce !== "string" || !sameText(claims.nonce, nonce)) return null;
      if (typeof claims.sub !== "string" || !claims.sub) return null;
      return claims;
    },
  };
}

/** Entra ID sends no email_verified and lets an email claim be any address an account was given; its optional claim
 * xms_edov says the address's domain is verified by the tenant. Without one of the two, an email could be spoofed. */
function emailVouched(claims: Record<string, unknown>): boolean {
  return claims.email_verified === true || claims.email_verified === "true" || claims.xms_edov === true || claims.xms_edov === "1";
}

export type OidcSignIn = ReturnType<typeof createOidcSignIn>;
