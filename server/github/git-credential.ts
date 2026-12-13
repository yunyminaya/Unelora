// GitHub for an unboxed bot's git on This computer: no broker there, so each bot spawn gets a credential helper for the
// github.com repositories cloned in its working folder (git-env.ts unboxedGitEnv), and for no other host or repository,
// that asks this server's loopback for the token with a secret minted for that spawn, which dies with the process, and
// names the repository; any other repository is refused. It is appended after the person's own helpers, so their own
// working credentials still win, and it is never written to any git config file. Only off Clouds and off a team (a
// Cloud's loopback is every bot's shell, and a boxed bot gets the broker's github grant instead).
// Known open risk: the token is the person's own and not narrowed to one repository, and an unboxed bot runs as the
// person, so one that reads its own secret and asks the address directly for a repository it has a clone of gets a
// token that works on every repository the person can reach; it can read what their own gh holds anyway. The bot box is
// the boundary that keeps the token out of a bot's hands.
import { randomBytes, timingSafeEqual } from "node:crypto";

import { GIT_CREDENTIAL_HEADER, GIT_CREDENTIAL_PATH, UNBOXED_REPOS_MAX, unboxedGitEnv } from "./git-env.ts";
import { clonedGithubRepos } from "./git-repos.ts";
import { githubSignedIn, githubToken } from "./token.ts";
import { PASS, type RouteHandler } from "../routes/table.ts";

/** A secret lives this long at most; its process's exit ends it sooner. */
export const GIT_CREDENTIAL_TTL_MS = 24 * 60 * 60_000;
const MAX_SECRETS = 2_000;

let served: { port: number; enabled(): boolean; now(): number } | null = null;
const secrets = new Map<string, { expires: number; repos: ReadonlySet<string> }>();

/** Test seam: forget every secret and the route's settings. */
export function resetGitCredentials(): void {
  secrets.clear();
  served = null;
}

/** An unboxed bot spawn's env with the helper added for the GitHub repositories cloned in `folders`, and what to call
 * when it exits; null leaves the spawn as it is (the route is not served here, it is a Cloud or a team, there is no
 * GitHub sign-in, or no GitHub clone there). */
export function unboxedGitCredential(env: Record<string, string | undefined>, folders: readonly string[]): { env: Record<string, string | undefined>; release(): void } | null {
  if (!served || !served.enabled() || !githubSignedIn("owner")) return null;
  const repos = [...clonedGithubRepos(folders)].slice(0, UNBOXED_REPOS_MAX);
  if (!repos.length) return null;
  const at = served.now();
  for (const [secret, held] of secrets) if (held.expires <= at) secrets.delete(secret);
  if (secrets.size >= MAX_SECRETS) secrets.delete(secrets.keys().next().value!);
  const secret = randomBytes(24).toString("base64url");
  secrets.set(secret, { expires: at + GIT_CREDENTIAL_TTL_MS, repos: new Set(repos.map((repo) => repo.toLowerCase())) });
  return { env: { ...env, ...unboxedGitEnv({ port: served.port, secret, repos, existing: env.GIT_CONFIG_PARAMETERS }) }, release: () => { secrets.delete(secret); } };
}

/** Whether `presented` is a live spawn's secret whose spawn may have a credential for `repo`. */
const allowed = (presented: string, repo: string, now: number): boolean => {
  const given = Buffer.from(presented);
  for (const [secret, held] of secrets) {
    const mine = Buffer.from(secret);
    if (held.expires > now && mine.length === given.length && timingSafeEqual(mine, given)) return held.repos.has(repo.toLowerCase());
  }
  return false;
};

/** The route git's helper asks: the owner-trust loopback only (never a shared server's bot shells), with a live spawn's secret; the answer is git's credential lines. */
export function createGitCredentialRoutes(deps: { port: number; enabled(): boolean; now?(): number }): RouteHandler {
  const now = deps.now ?? Date.now;
  served = { port: deps.port, enabled: deps.enabled, now };
  return async ({ req, res, url, path, method, auth }) => {
    if (path !== GIT_CREDENTIAL_PATH) return PASS;
    res.setHeader("cache-control", "no-store");
    const presented = req.headers[GIT_CREDENTIAL_HEADER];
    if (method !== "GET" || auth.kind !== "loopback" || auth.trust === "service" || !deps.enabled() || typeof presented !== "string" || !allowed(presented, url.searchParams.get("repo") ?? "", now())) {
      res.writeHead(403, { "content-type": "text/plain" }).end("forbidden\n");
      return;
    }
    const token = await githubToken("owner");
    if (!token) { res.writeHead(204).end(); return; }
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8" }).end(`username=x-access-token\npassword=${token}\n`);
  };
}
