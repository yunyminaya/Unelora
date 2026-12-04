import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";

import type { OidcSignIn } from "../oidc-sign-in.ts";
import { oidcRedirectUri, oidcSignInRoute } from "./oidc-sign-in.ts";

const issued: Array<{ email?: string; scopes: string[] }> = [];
const sessions = {
  attemptAllowed: () => ({ ok: true as const }),
  noteFailure: () => {},
  clearFailures: () => {},
  issue: (input: { label: string; scopes: ("admin" | "client")[]; email?: string }) => {
    issued.push(input);
    return { token: "omb_sess_fixture", session: { id: "s1", label: input.label, scopes: input.scopes, createdAt: 0, lastSeenAt: 0, expiresAt: Date.now() + 3_600_000 } };
  },
};

const oidc = {
  name: "Okta",
  start: async (redirectUri: string) => ({ url: `https://login.example.com/authorize?redirect_uri=${encodeURIComponent(redirectUri)}&state=st`, browser: "b1" }),
  finish: async (input: { state: string; code: string; browser: string; redirectUri: string }) =>
    input.browser === "b1" && input.state === "st" ? { ok: true as const, email: "ada@acme.test", userId: "oidc:x", scopes: ["client" as const] } : { ok: false as const, status: 400, error: "not this browser" },
} as unknown as OidcSignIn;

let server: Server | null = null;
afterEach(() => { server?.close(); server = null; issued.length = 0; });

async function serve(publicUrl: string | null, configured = true) {
  server = createServer((req, res) => {
    void oidcSignInRoute({ cloudHome: false, oidc: configured ? oidc : null, sessions: sessions as never, cookieName: "omb_s", publicUrl: () => publicUrl }, req, res, new URL(req.url ?? "/", "http://x"), req.method ?? "GET")
      .then((handled) => { if (!handled) res.writeHead(418).end(); });
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
}

describe("company sign-in routes", () => {
  it("returns people only to the configured address, never one a request names", () => {
    expect(oidcRedirectUri("https://unelora.acme.test/")).toBe("https://unelora.acme.test/api/auth/oidc/callback");
    expect(oidcRedirectUri("http://localhost:8080")).toBe("http://localhost:8080/api/auth/oidc/callback");
    expect(oidcRedirectUri("http://192.168.1.5:8799")).toBeNull();
    expect(oidcRedirectUri(null)).toBeNull();
  });

  it("is not there until it is set up with an https address", async () => {
    expect((await fetch(`${await serve("https://unelora.acme.test", false)}/api/auth/oidc/start`, { redirect: "manual" })).status).toBe(404);
    server?.close();
    expect((await fetch(`${await serve("http://192.168.1.5:8799")}/api/auth/oidc/start`, { redirect: "manual" })).status).toBe(404);
  });

  it("binds the sign-in to this browser and opens a session when it comes back", async () => {
    const base = await serve("https://unelora.acme.test");
    const started = await fetch(`${base}/api/auth/oidc/start`, { redirect: "manual" });
    expect(started.status).toBe(302);
    expect(started.headers.get("location")).toContain(encodeURIComponent("https://unelora.acme.test/api/auth/oidc/callback"));
    expect(started.headers.get("set-cookie")).toMatch(/^omb_oidc=b1; Path=\/api\/auth\/oidc; HttpOnly; SameSite=Lax; Max-Age=600; Secure$/);

    const stranger = await fetch(`${base}/api/auth/oidc/callback?state=st&code=c`, { redirect: "manual" });
    expect(stranger.status).toBe(400);
    expect(issued).toHaveLength(0);

    const back = await fetch(`${base}/api/auth/oidc/callback?state=st&code=c`, { redirect: "manual", headers: { cookie: "omb_oidc=b1" } });
    expect(back.status).toBe(302);
    expect(back.headers.get("location")).toBe("/");
    expect(back.headers.getSetCookie().some((c) => c.startsWith("omb_s=omb_sess_fixture") && c.includes("HttpOnly") && c.includes("Secure"))).toBe(true);
    expect(issued).toEqual([expect.objectContaining({ email: "ada@acme.test", scopes: ["client"] })]);
  });

  it("refuses when the provider says no", async () => {
    const base = await serve("https://unelora.acme.test");
    const back = await fetch(`${base}/api/auth/oidc/callback?error=access_denied`, { redirect: "manual", headers: { cookie: "omb_oidc=b1" } });
    expect(back.status).toBe(401);
    expect(issued).toHaveLength(0);
  });
});
