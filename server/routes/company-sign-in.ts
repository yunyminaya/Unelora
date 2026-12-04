import type { IncomingMessage, ServerResponse } from "node:http";

import { CompanyProviderError, type CompanyProviders } from "../company-providers.ts";
import { json } from "../harness/http.ts";
import { labelFromUserAgent, parseCookies, requestSource, serializeSessionCookie } from "../request-auth.ts";
import { cookieMaxAgeSeconds, type SessionRegistry } from "../sessions.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface CompanySignInRouteDeps {
  cloudHome: boolean;
  providers: CompanyProviders;
  /** Whether the server's own OpenID Connect provider, from its environment, is set up: it takes any other address. */
  defaultProvider: boolean;
  sessions: Pick<SessionRegistry, "attemptAllowed" | "noteFailure" | "clearFailures" | "issue">;
  cookieName: string;
  publicUrl(): string | null;
}

const SAML_COOKIE = "omb_saml";
const SAML_START = /^\/api\/auth\/saml\/start\/(p[0-9a-z]{6,20})$/;
const SAML_ACS = /^\/api\/auth\/saml\/acs\/(p[0-9a-z]{6,20})$/;
const SAML_METADATA = /^\/api\/auth\/saml\/metadata\/(p[0-9a-z]{6,20})$/;
const BODY_MAX = 512 * 1024;

/** SAML answers by a POST from the provider's own site, so its browser cookie has to cross sites: https only. */
function httpsBase(publicUrl: string | null): string | null {
  try {
    const url = publicUrl ? new URL(publicUrl) : null;
    return url?.protocol === "https:" ? url.origin : null;
  } catch {
    return null;
  }
}

function samlCookie(value: string, maxAge: number): string {
  return [`${SAML_COOKIE}=${value}`, "Path=/api/auth/saml", "HttpOnly", "Secure", "SameSite=None", `Max-Age=${maxAge}`].join("; ");
}

function page(res: ServerResponse, status: number, message: string) {
  res.statusCode = status;
  res.setHeader("content-type", "text/plain; charset=utf-8");
  res.setHeader("cache-control", "no-store");
  res.end(`${message}\n\nOpen /pair to try again.\n`);
}

const redirect = (res: ServerResponse, location: string) => {
  res.setHeader("cache-control", "no-store");
  res.writeHead(302, { location }).end();
  return true;
};

async function formBody(req: IncomingMessage): Promise<URLSearchParams | null> {
  if (!/^application\/x-www-form-urlencoded\b/i.test(String(req.headers["content-type"] ?? ""))) return null;
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > BODY_MAX) return null;
  }
  return new URLSearchParams(raw);
}

/** The public half: which provider a work email uses, and SAML's three addresses. True when it answered. */
export async function companySignInRoute(deps: CompanySignInRouteDeps, req: IncomingMessage, res: ServerResponse, url: URL, method: string): Promise<boolean> {
  const path = url.pathname;
  const start = SAML_START.exec(path), acs = SAML_ACS.exec(path), metadata = SAML_METADATA.exec(path);
  if (!(path === "/api/auth/company" && method === "GET") && !(start && method === "GET") && !(acs && method === "POST") && !(metadata && method === "GET")) return false;
  if (deps.cloudHome) {
    json(res, 403, { error: "a Cloud home signs in through its Admin", code: "cloud_personal" });
    return true;
  }
  if (path === "/api/auth/company") {
    const domain = (url.searchParams.get("domain") ?? "").trim().toLowerCase().replace(/^.*@/, "").slice(0, 253);
    const provider = domain ? deps.providers.forEmail(`someone@${domain}`) : undefined;
    if (provider?.protocol === "oidc") return redirect(res, `/api/auth/oidc/start?provider=${provider.id}`);
    if (provider?.protocol === "saml") return redirect(res, `/api/auth/saml/start/${provider.id}`);
    if (deps.defaultProvider) return redirect(res, "/api/auth/oidc/start");
    page(res, 404, domain ? "No company sign-in is set up for that email's domain." : "Type your work email to sign in with your company.");
    return true;
  }
  const base = httpsBase(deps.publicUrl());
  if (!base) {
    page(res, 404, "SAML sign-in needs this server's public https address.");
    return true;
  }
  if (metadata) {
    const xml = deps.providers.samlMetadata(metadata[1]!, base);
    if (!xml) {
      json(res, 404, { error: "no such SAML provider" });
      return true;
    }
    res.writeHead(200, { "content-type": "application/samlmetadata+xml; charset=utf-8", "cache-control": "no-store" }).end(xml);
    return true;
  }
  const source = requestSource(req);
  const allowed = deps.sessions.attemptAllowed(source);
  if (!allowed.ok) {
    page(res, 429, `Too many sign-in attempts. Try again in ${Math.ceil(allowed.retryAfterMs / 1000)} seconds.`);
    return true;
  }
  try {
    if (start) {
      const started = await deps.providers.samlStart(start[1]!, base);
      res.setHeader("set-cookie", samlCookie(started.browser, 600));
      return redirect(res, started.url);
    }
    const form = await formBody(req);
    const finished = !form
      ? { ok: false as const, status: 400, error: "the provider's answer could not be read" }
      : await deps.providers.samlFinish(acs![1]!, base, { response: form.get("SAMLResponse") ?? "", relayState: form.get("RelayState") ?? "", browser: parseCookies(req.headers.cookie).get(SAML_COOKIE) ?? "" });
    if (!finished.ok) {
      if (finished.status === 401 || finished.status === 403) deps.sessions.noteFailure(source);
      console.warn(`company sign-in refused from ${source}: ${finished.error}`);
      res.setHeader("set-cookie", samlCookie("", 0));
      page(res, finished.status, `Company sign-in did not work: ${finished.error}.`);
      return true;
    }
    deps.sessions.clearFailures(source);
    const issued = deps.sessions.issue({ label: labelFromUserAgent(req.headers["user-agent"]), scopes: finished.scopes, userId: finished.userId, email: finished.email });
    res.setHeader("set-cookie", [samlCookie("", 0), serializeSessionCookie(deps.cookieName, issued.token, { secure: true, maxAgeSeconds: cookieMaxAgeSeconds(issued.session) })]);
    return redirect(res, "/");
  } catch (error) {
    if (error instanceof CompanyProviderError) {
      page(res, error.status, error.message);
      return true;
    }
    console.warn(`company sign-in failed: ${error instanceof Error ? error.message : String(error)}`);
    page(res, 502, "The company sign-in provider could not be reached or answered something unexpected.");
    return true;
  }
}

const ONE = /^\/api\/company-providers\/(p[0-9a-z]{6,20})$/;

/** The admin half. Security: none of these paths is in CLIENT_ALLOW (server/request-auth.ts), so only the owner and
 * admins reach them, and a client secret goes in and never comes back out. */
export function createCompanyProviderRoutes(providers: CompanyProviders, publicUrl: () => string | null): RouteHandler {
  return async ({ req, res, path, method, json: reply, readBody }) => {
    if (!path.startsWith("/api/company-providers")) return PASS;
    const base = httpsBase(publicUrl());
    try {
      if (path === "/api/company-providers") {
        if (method === "GET") return reply(res, 200, { providers: providers.view(base), samlReady: base !== null });
        if (method === "POST") { const added = providers.add(await readBody(req, 64_000)); return reply(res, 201, { provider: providers.view(base).find((one) => one.id === added.id) }); }
        return reply(res, 405, { error: "use GET or POST" });
      }
      const one = ONE.exec(path);
      if (!one) return PASS;
      if (method === "PUT") { const saved = providers.update(one[1]!, await readBody(req, 64_000)); return saved ? reply(res, 200, { provider: providers.view(base).find((p) => p.id === saved.id) }) : reply(res, 404, { error: "no such provider" }); }
      if (method === "DELETE") return providers.remove(one[1]!) ? reply(res, 200, { removed: true }) : reply(res, 404, { error: "no such provider" });
      return reply(res, 405, { error: "use PUT or DELETE" });
    } catch (error) {
      if (error instanceof CompanyProviderError) return reply(res, error.status, { error: error.message });
      throw error;
    }
  };
}
