import type { IncomingMessage, ServerResponse } from "node:http";

import type { OidcSignIn } from "../oidc-sign-in.ts";
import { json } from "../harness/http.ts";
import { labelFromUserAgent, parseCookies, requestSource, serializeSessionCookie } from "../request-auth.ts";
import { cookieMaxAgeSeconds, type SessionRegistry } from "../sessions.ts";

export interface OidcSignInRouteDeps {
  cloudHome: boolean;
  oidc: OidcSignIn | null;
  /** A company provider an admin added, by id. */
  provider?: (id: string) => OidcSignIn | null;
  sessions: Pick<SessionRegistry, "attemptAllowed" | "noteFailure" | "clearFailures" | "issue">;
  cookieName: string;
  /** The address this server is configured to be reached at: the provider sends people back there, never to a host a
   * request merely claims. */
  publicUrl(): string | null;
}

const BROWSER_COOKIE = "omb_oidc";
const CALLBACK = "/api/auth/oidc/callback";

/** The configured address the provider returns to: https, or loopback while trying it out on one computer. */
export function oidcRedirectUri(publicUrl: string | null): string | null {
  if (!publicUrl) return null;
  try {
    const url = new URL(publicUrl);
    const loopback = url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1");
    if (url.protocol !== "https:" && !loopback) return null;
    return `${url.origin}${CALLBACK}`;
  } catch {
    return null;
  }
}

function browserCookie(value: string, secure: boolean, maxAge: number): string {
  return [`${BROWSER_COOKIE}=${value}`, "Path=/api/auth/oidc", "HttpOnly", "SameSite=Lax", `Max-Age=${maxAge}`, ...(secure ? ["Secure"] : [])].join("; ");
}

function page(res: ServerResponse, status: number, message: string) {
  res.statusCode = status;
  res.setHeader("content-type", "text/plain; charset=utf-8");
  res.setHeader("cache-control", "no-store");
  res.end(`${message}\n\nOpen /pair to try again.\n`);
}

export async function oidcSignInRoute(deps: OidcSignInRouteDeps, req: IncomingMessage, res: ServerResponse, url: URL, method: string): Promise<boolean> {
  const path = url.pathname;
  if (method !== "GET" || (path !== "/api/auth/oidc/start" && path !== CALLBACK)) return false;
  if (deps.cloudHome) {
    json(res, 403, { error: "a Cloud home signs in through its Admin", code: "cloud_personal" });
    return true;
  }
  const redirectUri = oidcRedirectUri(deps.publicUrl());
  const carried = path === CALLBACK ? (parseCookies(req.headers.cookie).get(BROWSER_COOKIE) ?? "") : "";
  const providerId = path === CALLBACK ? (/^(p[0-9a-z]{6,20})\./.exec(carried)?.[1] ?? "") : (url.searchParams.get("provider") ?? "");
  const oidc = providerId ? deps.provider?.(providerId) ?? null : deps.oidc;
  if (!oidc || !redirectUri) {
    json(res, 404, { error: "company sign-in is not set up on this server" });
    return true;
  }
  const secure = redirectUri.startsWith("https://");
  const source = requestSource(req);
  const allowed = deps.sessions.attemptAllowed(source);
  if (!allowed.ok) {
    page(res, 429, `Too many sign-in attempts. Try again in ${Math.ceil(allowed.retryAfterMs / 1000)} seconds.`);
    return true;
  }
  try {
    if (path === "/api/auth/oidc/start") {
      const started = await oidc.start(redirectUri);
      res.setHeader("set-cookie", browserCookie(providerId ? `${providerId}.${started.browser}` : started.browser, secure, 600));
      res.setHeader("cache-control", "no-store");
      res.writeHead(302, { location: started.url }).end();
      return true;
    }
    const providerError = url.searchParams.get("error");
    const finished = providerError
      ? { ok: false as const, status: 401, error: `the provider refused: ${providerError.replace(/[^\w.-]/g, "").slice(0, 60)}` }
      : await oidc.finish({
        state: url.searchParams.get("state") ?? "",
        code: url.searchParams.get("code") ?? "",
        browser: providerId ? carried.slice(providerId.length + 1) : carried,
        redirectUri,
      });
    if (!finished.ok) {
      if (finished.status === 401 || finished.status === 403) deps.sessions.noteFailure(source);
      console.warn(`company sign-in refused from ${source}: ${finished.error}`);
      res.setHeader("set-cookie", browserCookie("", secure, 0));
      page(res, finished.status, `Company sign-in did not work: ${finished.error}.`);
      return true;
    }
    deps.sessions.clearFailures(source);
    const issued = deps.sessions.issue({ label: labelFromUserAgent(req.headers["user-agent"]), scopes: finished.scopes, userId: finished.userId, email: finished.email });
    res.setHeader("set-cookie", [
      browserCookie("", secure, 0),
      serializeSessionCookie(deps.cookieName, issued.token, { secure, maxAgeSeconds: cookieMaxAgeSeconds(issued.session) }),
    ]);
    res.setHeader("cache-control", "no-store");
    res.writeHead(302, { location: "/" }).end();
    return true;
  } catch (error) {
    console.warn(`company sign-in failed: ${error instanceof Error ? error.message : String(error)}`);
    page(res, 502, "The company sign-in provider could not be reached or answered something unexpected.");
    return true;
  }
}
