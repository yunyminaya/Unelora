// Server groups: the owner joins two of their own servers so each one's coordinator can talk to the other's, as a teammate
// on another server (server/remote-teammates.ts). One server makes a code for a group it names; the owner pastes that
// code on the other server, which calls back once, and from then on each holds a key for the other's coordinator.
//
// Security:
// - Only encrypted addresses: https, or a Tailscale name (`*.ts.net`). A plain-http LAN address is refused here whatever
//   the "only encrypted connections" setting says, and so is a server that has no encrypted address of its own.
// - Each key a link makes is its own (bot-api.ts link keys): it only talks. It never acts as the owner, never replaces the
//   key the owner handed out, and goes when the link is removed. Nothing else crosses: no repository access, no folders,
//   no other bots, no settings.
// - A code is one use, lasts 15 minutes and is kept hashed only. It is the owner's to paste: whoever has it can join
//   their server to this one's group, so it is shown once and never logged.
// - A server the owner never joins stays apart: there is no discovery, and nothing joins on its own.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname, join } from "node:path";
import { z } from "zod";

import { writeFileAtomic } from "./atomic.ts";
import type { BotApiManager } from "./bot-api.ts";
import { DATA_DIR } from "./config.ts";
import { encryptedAddress, NOT_ENCRYPTED, RemoteTeammateError, teammateFetch, type RemoteTeammates } from "./remote-teammates.ts";
import { PASS, type RouteHandler } from "./routes/table.ts";
import { parseJson } from "./schema.ts";
import { json as send, readRawBody } from "./webhook-ingress.ts";

export const SERVER_LINK_PATH = "/hooks/api/server-link";
const CODE_PREFIX = "unelora-group:";
const CODE_MS = 15 * 60_000;
const MAX_PENDING = 20;
const MAX_LINKS = 200;
const CALL_MS = 20_000;
/** Codes tried on the public door in a minute before it answers 429: a code is 32 random bytes, this only spares the disk. */
const TRIES_PER_MINUTE = 30;
const KEY = /^bak_[\w-]{16,200}$/;
const BOT_ID = /^[\w-]{1,128}$/;
const TOKEN = /^[\w-]{43}$/;

const label = z.string().trim().min(1).max(60).refine((value) => !/[\r\n]/.test(value), "one line");
const pendingSchema = z.object({ tokenHash: z.string().regex(/^[a-f0-9]{64}$/), group: label, name: label, expiresAt: z.number() });
const linkSchema = z.object({
  id: z.string().uuid(), group: label, name: label, linkKeyId: z.string().uuid(), teammateId: z.string().uuid(), createdAt: z.number(),
});
const fileSchema = z.object({ version: z.literal(1), pending: z.array(pendingSchema), links: z.array(linkSchema) });
const codeSchema = z.object({ v: z.literal(1), base: z.string().min(1).max(300), group: label, name: label, token: z.string().regex(TOKEN) }).strict();
const callSchema = z.object({ token: z.string().regex(TOKEN), group: label, name: label, base: z.string().min(1).max(300), bot: z.string().regex(BOT_ID), key: z.string().regex(KEY) }).strict();
const answerSchema = z.object({ name: label, bot: z.string().regex(BOT_ID), key: z.string().regex(KEY) });

export type ServerLink = z.output<typeof linkSchema>;

export class ServerLinkError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) { super(message); this.status = status; }
}

export interface ServerLinksDeps {
  teammates: RemoteTeammates;
  keys: Pick<BotApiManager, "addLinkKey" | "removeLinkKey">;
  /** This server's coordinator: the bot a linked server talks to. */
  coordinator(): { id: string; name: string } | null;
  /** Where other servers reach this one's webhook receiver (the Bot API lives under it), or "" when it has none. */
  ownBase(): string;
  file?: string;
  now?: () => number;
  fetch?: typeof fetch;
}

const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const sameHash = (a: string, b: string) => { const x = Buffer.from(a, "hex"), y = Buffer.from(b, "hex"); return x.length === y.length && timingSafeEqual(x, y); };

export function encodeCode(fields: z.input<typeof codeSchema>): string {
  return CODE_PREFIX + Buffer.from(JSON.stringify(fields)).toString("base64url");
}

export function decodeCode(code: string): z.output<typeof codeSchema> {
  const text = code.trim();
  if (!text.startsWith(CODE_PREFIX)) throw new ServerLinkError("that is not a group code: it starts with unelora-group:");
  let parsed: unknown;
  try { parsed = parseJson(Buffer.from(text.slice(CODE_PREFIX.length), "base64url").toString("utf8")); } catch { throw new ServerLinkError("that group code is cut or changed: copy it again"); }
  const fields = codeSchema.safeParse(parsed);
  if (!fields.success) throw new ServerLinkError("that group code is cut or changed: copy it again");
  return fields.data;
}

export class ServerLinks {
  private readonly file: string;
  private readonly now: () => number;
  private pending: z.output<typeof pendingSchema>[] = [];
  private links: ServerLink[] = [];
  private tries: number[] = [];
  private unreadable = false;
  private readonly deps: ServerLinksDeps;

  constructor(deps: ServerLinksDeps) {
    this.deps = deps;
    this.file = deps.file ?? join(DATA_DIR, "server-links.json");
    this.now = deps.now ?? Date.now;
    try {
      const parsed = fileSchema.safeParse(parseJson(readFileSync(this.file, "utf8")));
      if (!parsed.success) throw parsed.error;
      ({ pending: this.pending, links: this.links } = parsed.data);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") { this.unreadable = true; console.error(`server links: ignoring unreadable ${this.file}`); }
    }
  }

  list(): ServerLink[] {
    return this.links.map((link) => ({ ...link }));
  }

  /** What the settings page shows: the links, and whether this server can make or take a code. */
  view(): { links: (ServerLink & { host?: string })[]; encryptedOnly: boolean; reachable: boolean; coordinator: string | null } {
    // The other server's host name only (no key, no path), so the phone can switch to it when it is paired there too.
    const host = (id: string) => { try { return new URL(this.deps.teammates.get(id)?.base ?? "").hostname || undefined; } catch { return undefined; } };
    return { links: this.list().map((link) => ({ ...link, ...(host(link.teammateId) ? { host: host(link.teammateId) } : {}) })), encryptedOnly: this.deps.teammates.encryptedOnly(), reachable: this.reachable(), coordinator: this.deps.coordinator()?.name ?? null };
  }

  /** A one-use code for `group`, naming this server `name` to the one that joins. */
  invite(input: unknown): { code: string; expiresAt: number } {
    const { group, name } = z.object({ group: label, name: label }).strict().parse(input);
    this.assertReady();
    const token = randomBytes(32).toString("base64url");
    const expiresAt = this.now() + CODE_MS;
    const pending = [...this.live(), { tokenHash: hash(token), group, name, expiresAt }].slice(-MAX_PENDING);
    this.save(pending, this.links);
    return { code: encodeCode({ v: 1, base: this.deps.ownBase(), group, name, token }), expiresAt };
  }

  /** Joins the server a code names to its group: this server calls it once with a key for its own coordinator, and keeps
   * the key it answers with. */
  async join(input: unknown): Promise<ServerLink> {
    const { code, name } = z.object({ code: z.string().min(1).max(2_000), name: label }).strict().parse(input);
    const invite = decodeCode(code);
    if (!encryptedAddress(invite.base)) throw new ServerLinkError(NOT_ENCRYPTED);
    this.assertReady();
    const coordinator = this.deps.coordinator()!;
    const mine = this.deps.keys.addLinkKey(coordinator.id);
    let answer: z.output<typeof answerSchema>;
    try {
      const response = await (this.deps.fetch ?? teammateFetch)(`${invite.base.replace(/\/+$/, "")}${SERVER_LINK_PATH}`, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(CALL_MS), headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: invite.token, group: invite.group, name, base: this.deps.ownBase(), bot: coordinator.id, key: mine.key }),
      });
      const body = await response.json().catch(() => null) as { error?: unknown } | null;
      if (!response.ok) throw new ServerLinkError(typeof body?.error === "string" ? `the other server said: ${body.error.slice(0, 200)}` : `the other server answered ${response.status}`, 502);
      const parsed = answerSchema.safeParse(body);
      if (!parsed.success) throw new ServerLinkError("the other server's answer wasn't a group link's", 502);
      answer = parsed.data;
      const teammate = this.deps.teammates.addLinked({ name: `${answer.name} · ${invite.group}`, base: invite.base, botId: answer.bot, key: answer.key, group: invite.group });
      return this.keep({ group: invite.group, name: invite.name, linkKeyId: mine.id, teammateId: teammate.id });
    } catch (error) {
      this.deps.keys.removeLinkKey(mine.id);
      if (error instanceof ServerLinkError || error instanceof RemoteTeammateError) throw error;
      throw new ServerLinkError(`the other server could not be reached (${error instanceof Error ? error.message.slice(0, 200) : "no answer"})`, 502);
    }
  }

  /** The other server's call with a code this one made: answers with a key for this server's coordinator. */
  accept(input: unknown): z.output<typeof answerSchema> {
    const call = callSchema.safeParse(input);
    if (!call.success) throw new ServerLinkError("send the group link's fields");
    const now = this.now();
    const live = this.live();
    const index = live.findIndex((entry) => sameHash(entry.tokenHash, hash(call.data.token)));
    if (index === -1) throw new ServerLinkError("that group code was used, expired or never made here", 403);
    const invite = live[index]!;
    if (invite.group !== call.data.group) throw new ServerLinkError("that group code was made for another group", 403);
    if (!encryptedAddress(call.data.base)) throw new ServerLinkError(NOT_ENCRYPTED);
    this.assertReady();
    // Spent before anything else is kept: a code that failed past here is not tried again.
    this.save(live.filter((_, at) => at !== index), this.links);
    const coordinator = this.deps.coordinator()!;
    const mine = this.deps.keys.addLinkKey(coordinator.id);
    try {
      const teammate = this.deps.teammates.addLinked({ name: `${call.data.name} · ${invite.group}`, base: call.data.base, botId: call.data.bot, key: call.data.key, group: invite.group });
      this.keep({ group: invite.group, name: call.data.name, linkKeyId: mine.id, teammateId: teammate.id }, now);
    } catch (error) {
      this.deps.keys.removeLinkKey(mine.id);
      throw error;
    }
    return { name: invite.name, bot: coordinator.id, key: mine.key };
  }

  /** Ends a link here: its key no longer works and the other server's coordinator is no longer a teammate. */
  remove(id: string): boolean {
    const link = this.links.find((entry) => entry.id === id);
    if (!link) return false;
    this.assertWritable();
    this.deps.keys.removeLinkKey(link.linkKeyId);
    this.deps.teammates.remove(link.teammateId);
    this.save(this.pending, this.links.filter((entry) => entry.id !== id));
    return true;
  }

  /** The public door on the webhook receiver: true when it answered. */
  async door(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    if (url.pathname !== SERVER_LINK_PATH) return false;
    if (req.method !== "POST") { send(res, 405, { error: "use POST" }); return true; }
    const now = this.now();
    this.tries = this.tries.filter((at) => now - at < 60_000);
    if (this.tries.length >= TRIES_PER_MINUTE) { send(res, 429, { error: "too many tries; wait a minute" }); return true; }
    this.tries.push(now);
    try {
      let body: unknown;
      try { body = parseJson(await readRawBody(req)); } catch { throw new ServerLinkError("send JSON"); }
      send(res, 200, this.accept(body));
    } catch (error) {
      const status = error instanceof ServerLinkError || error instanceof RemoteTeammateError ? error.status : 500;
      send(res, status, { error: status === 500 ? "the group link could not be saved" : (error as Error).message });
    }
    return true;
  }

  /** The owner's routes: list, make a code, join with one, remove a link, and the only-encrypted switch. */
  routes(): RouteHandler {
    return async ({ req, res, path, method, json, readBody }) => {
      if (!path.startsWith("/api/server-links")) return PASS;
      try {
        if (path === "/api/server-links" && method === "GET") return json(res, 200, this.view());
        if (path === "/api/server-links/invite" && method === "POST") return json(res, 201, this.invite(await readBody(req, 4_000)));
        if (path === "/api/server-links/join" && method === "POST") return json(res, 201, { link: await this.join(await readBody(req, 8_000)) });
        if (path === "/api/server-links/encrypted-only" && method === "POST") {
          const { on } = z.object({ on: z.boolean() }).strict().parse(await readBody(req, 1_000));
          this.deps.teammates.setEncryptedOnly(on);
          return json(res, 200, this.view());
        }
        const one = /^\/api\/server-links\/([0-9a-f-]{36})$/.exec(path);
        if (one && method === "DELETE") return this.remove(one[1]!) ? json(res, 200, { removed: true }) : json(res, 404, { error: "no such link" });
        return json(res, 405, { error: "not a server group route" });
      } catch (error) {
        if (error instanceof z.ZodError) return json(res, 400, { error: error.issues[0]?.message ?? "bad request" });
        if (error instanceof ServerLinkError || error instanceof RemoteTeammateError) return json(res, error.status, { error: error.message });
        throw error;
      }
    };
  }

  private reachable(): boolean {
    const base = this.deps.ownBase();
    return Boolean(base) && encryptedAddress(base);
  }

  private assertReady(): void {
    this.assertWritable();
    if (!this.deps.coordinator()) throw new ServerLinkError("this server has no coordinator to link", 409);
    if (!this.reachable()) throw new ServerLinkError("other servers can't reach this one encrypted: give it an https address or a Tailscale name (….ts.net) for webhooks first", 409);
    if (this.links.length >= MAX_LINKS) throw new ServerLinkError(`at most ${MAX_LINKS} linked servers`, 409);
  }

  private assertWritable(): void {
    if (this.unreadable) throw new ServerLinkError("server-links.json could not be read; repair it and restart Unelora first", 503);
  }

  private live(): z.output<typeof pendingSchema>[] {
    return this.pending.filter((entry) => entry.expiresAt > this.now());
  }

  private keep(fields: Omit<ServerLink, "id" | "createdAt">, at = this.now()): ServerLink {
    const link: ServerLink = { id: randomUUID(), createdAt: at, ...fields };
    this.save(this.live(), [...this.links, link]);
    return { ...link };
  }

  private save(pending: z.output<typeof pendingSchema>[], links: ServerLink[]): void {
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileAtomic(this.file, JSON.stringify({ version: 1, pending, links }, null, 2), { mode: 0o600 });
    this.pending = pending;
    this.links = links;
  }
}
