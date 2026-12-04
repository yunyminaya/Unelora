import { createPublicKey, verify, type webcrypto } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { BotConversations } from "../bot-conversations.ts";

const MESSAGE_MAX = 20_000;
/** Teams accepts about 28 KB per message. */
const REPLY_MAX = 20_000;
const BODY_MAX = 256 * 1024;
const SEEN_MAX = 2_000;
const KEYS_FOR_MS = 24 * 60 * 60_000;
const CLOCK_SKEW_S = 300;

/** Bot Framework's sign-in for channel-to-bot requests, https://learn.microsoft.com/azure/bot-service/rest-api/bot-framework-rest-connector-authentication */
const OPENID_CONFIG = "https://login.botframework.com/v1/.well-known/openidconfiguration";
const ISSUER = "https://api.botframework.com";
/** Security invariant: the bot's token is sent only to a Bot Framework service URL on these hosts, over HTTPS. */
const SERVICE_HOSTS = [/\.botframework\.com$/, /\.trafficmanager\.net$/, /\.botframework\.us$/, /\.botframework\.azure\.cn$/];

export interface TeamsConfig {
  appId: string;
  appPassword: string;
  /** The Entra tenant of a single-tenant bot; `botframework.com` for a multi-tenant one. */
  tenant: string;
  /** Entra object ids (aadObjectId) of the people who may write to the bot. Empty: nobody. */
  users: readonly string[];
  /** `https://…/hooks/api/bots/<id>/messages`, as Bot settings → Bot API shows it. */
  botUrl: string;
  botKey: string;
  stateFile: string;
  port: number;
}

export interface Activity {
  type?: string; id?: string; text?: string; serviceUrl?: string; channelId?: string;
  from?: { id?: string; aadObjectId?: string };
  conversation?: { id?: string; conversationType?: string };
  recipient?: { id?: string; name?: string };
  entities?: Array<{ type?: string; text?: string; mentioned?: { id?: string } }>;
}

export function readConfig(env: NodeJS.ProcessEnv): TeamsConfig {
  const need = (name: string, shape: RegExp, hint: string) => {
    const value = env[name]?.trim() ?? "";
    if (!shape.test(value)) throw new Error(`${name} must be ${hint}.`);
    return value;
  };
  const guid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const botUrl = new URL(need("UNELORA_BOT_URL", /\/hooks\/api\/bots\/[\w-]{1,128}\/messages$/, "the bot's Bot API address"));
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(botUrl.hostname);
  if (botUrl.username || botUrl.password || (botUrl.protocol !== "https:" && !(botUrl.protocol === "http:" && loopback))) throw new Error("UNELORA_BOT_URL must use HTTPS, or HTTP on this computer.");
  const tenant = env.TEAMS_TENANT_ID?.trim() || "botframework.com";
  if (tenant !== "botframework.com" && !guid.test(tenant)) throw new Error("TEAMS_TENANT_ID must be the tenant's id.");
  const port = Number(env.TEAMS_PORT ?? "3978");
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("TEAMS_PORT must be a port number.");
  return {
    appId: need("TEAMS_APP_ID", guid, "the bot's Microsoft App ID"),
    appPassword: need("TEAMS_APP_PASSWORD", /^\S{8,}$/, "the bot's client secret"),
    tenant,
    users: need("TEAMS_ALLOWED_USERS", new RegExp(`^${guid.source.slice(1, -1)}(\\s*,\\s*${guid.source.slice(1, -1)})*$`, "i"), "the Entra object ids of the people who may write to the bot, separated by commas").toLowerCase().split(/\s*,\s*/),
    botUrl: botUrl.href,
    botKey: need("UNELORA_BOT_KEY", /^\S{16,}$/, "the bot's Bot API key"),
    stateFile: need("UNELORA_TEAMS_STATE", /^\/.+/, "an absolute file path"),
    port,
  };
}

export function trustedServiceUrl(value: string | undefined): URL | null {
  if (!value) return null;
  let url: URL;
  try { url = new URL(value); } catch { return null; }
  return url.protocol === "https:" && !url.username && !url.password && SERVICE_HOSTS.some((host) => host.test(url.hostname)) ? url : null;
}

/** What a person asked the bot, or null when the activity is not a message for it. */
export function askedOf(activity: Activity, users: readonly string[]): { conversation: string; text: string; user: string } | null {
  const user = activity.from?.aadObjectId?.toLowerCase();
  if (activity.type !== "message" || activity.channelId !== "msteams" || !user || !users.includes(user) || !activity.conversation?.id) return null;
  let text = activity.text ?? "";
  for (const entity of activity.entities ?? []) {
    if (entity.type === "mention" && entity.mentioned?.id === activity.recipient?.id && entity.text) text = text.split(entity.text).join(" ");
  }
  text = text.replace(/<at>[^<]*<\/at>/g, " ").trim().slice(0, MESSAGE_MAX);
  return text ? { conversation: activity.conversation.id, text, user } : null;
}

export function teamsText(reply: string): string {
  return reply.length <= REPLY_MAX ? reply : `${reply.slice(0, REPLY_MAX)}…`;
}

const b64url = (part: string) => Buffer.from(part, "base64url");

type Keys = { at: number; keys: Array<webcrypto.JsonWebKey & { kid?: string; endorsements?: string[] }> };

/** Checks a Bot Framework bearer token: signature, issuer, audience, time, the Teams endorsement and the service URL it was issued for. */
export class TokenCheck {
  readonly #appId: string;
  readonly #fetch: typeof fetch;
  readonly #now: () => number;
  #keys: Keys | null = null;

  constructor(appId: string, { fetchImpl = fetch, now = Date.now }: { fetchImpl?: typeof fetch; now?: () => number } = {}) {
    this.#appId = appId;
    this.#fetch = fetchImpl;
    this.#now = now;
  }

  async #signingKeys(refresh: boolean): Promise<Keys["keys"]> {
    if (this.#keys && !refresh && this.#now() - this.#keys.at < KEYS_FOR_MS) return this.#keys.keys;
    const config = await (await this.#fetch(OPENID_CONFIG, { redirect: "error", signal: AbortSignal.timeout(15_000) })).json() as { jwks_uri?: string; issuer?: string };
    if (!config.jwks_uri?.startsWith("https://login.botframework.com/")) throw new Error("Bot Framework's sign-in gave an unexpected key address.");
    const set = await (await this.#fetch(config.jwks_uri, { redirect: "error", signal: AbortSignal.timeout(15_000) })).json() as { keys?: Keys["keys"] };
    this.#keys = { at: this.#now(), keys: Array.isArray(set.keys) ? set.keys : [] };
    return this.#keys.keys;
  }

  /** True only for a token Microsoft signed for this bot, for requests from `serviceUrl`. */
  async valid(authorization: string | undefined, serviceUrl: string | undefined): Promise<boolean> {
    const token = /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/.exec(authorization ?? "")?.[1];
    if (!token || !serviceUrl) return false;
    const [head, body, signature] = token.split(".") as [string, string, string];
    let header: { alg?: string; kid?: string }, claims: { iss?: string; aud?: string; exp?: number; nbf?: number; serviceurl?: string; serviceUrl?: string };
    try { header = JSON.parse(b64url(head).toString("utf8")); claims = JSON.parse(b64url(body).toString("utf8")); } catch { return false; }
    if (header.alg !== "RS256" || !header.kid) return false;
    let key = (await this.#signingKeys(false)).find((candidate) => candidate.kid === header.kid);
    if (!key) key = (await this.#signingKeys(true)).find((candidate) => candidate.kid === header.kid);
    if (!key || (key.endorsements && !key.endorsements.includes("msteams"))) return false;
    const { kid: _kid, endorsements: _endorsements, ...jwk } = key;
    let signed: boolean;
    try { signed = verify("RSA-SHA256", Buffer.from(`${head}.${body}`), createPublicKey({ key: jwk, format: "jwk" }), b64url(signature)); } catch { return false; }
    if (!signed) return false;
    const now = this.#now() / 1000;
    const issuedFor = claims.serviceurl ?? claims.serviceUrl;
    return claims.iss === ISSUER && claims.aud === this.#appId
      && typeof claims.exp === "number" && claims.exp + CLOCK_SKEW_S > now
      && (claims.nbf === undefined || claims.nbf - CLOCK_SKEW_S <= now)
      && issuedFor !== undefined && issuedFor.replace(/\/+$/, "") === serviceUrl.replace(/\/+$/, "");
  }
}

export class TeamsBridge {
  readonly #config: TeamsConfig;
  readonly #fetch: typeof fetch;
  readonly #log: (line: string) => void;
  readonly #check: TokenCheck;
  readonly #conversations: BotConversations;
  readonly #seen = new Set<string>();
  readonly #queues = new Map<string, Promise<void>>();
  #token: { value: string; until: number } | null = null;

  constructor(config: TeamsConfig, { fetchImpl = fetch, log = console.log, readEveryMs, check }: { fetchImpl?: typeof fetch; log?: (line: string) => void; readEveryMs?: number; check?: TokenCheck } = {}) {
    this.#config = config;
    this.#fetch = fetchImpl;
    this.#log = log;
    this.#check = check ?? new TokenCheck(config.appId, { fetchImpl });
    this.#conversations = new BotConversations(config, { fetchImpl, log, readEveryMs });
  }

  async #botToken(): Promise<string> {
    if (this.#token && this.#token.until > Date.now() + 60_000) return this.#token.value;
    const response = await this.#fetch(`https://login.microsoftonline.com/${encodeURIComponent(this.#config.tenant)}/oauth2/v2.0/token`, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(30_000),
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "client_credentials", client_id: this.#config.appId, client_secret: this.#config.appPassword, scope: "https://api.botframework.com/.default" }),
    });
    const answer = await response.json().catch(() => ({})) as { access_token?: string; expires_in?: number };
    if (!response.ok || !answer.access_token) throw new Error(`Microsoft refused the bot's sign-in (HTTP ${response.status}).`);
    this.#token = { value: answer.access_token, until: Date.now() + (answer.expires_in ?? 3600) * 1000 };
    return answer.access_token;
  }

  async #reply(service: URL, activity: Activity, text: string): Promise<void> {
    const base = service.href.replace(/\/+$/, "");
    const path = `/v3/conversations/${encodeURIComponent(activity.conversation!.id!)}/activities/${encodeURIComponent(activity.id ?? "")}`;
    const response = await this.#fetch(`${base}${path}`, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(30_000),
      headers: { authorization: `Bearer ${await this.#botToken()}`, "content-type": "application/json" },
      body: JSON.stringify({ type: "message", text: teamsText(text), textFormat: "plain", replyToId: activity.id }),
    });
    if (!response.ok) throw new Error(`Teams refused the reply (HTTP ${response.status}).`);
  }

  /** One activity Microsoft sent, already checked. Messages of one person in one conversation are answered in order. */
  handle(activity: Activity, service: URL): Promise<void> {
    if (activity.id) {
      if (this.#seen.has(activity.id)) return Promise.resolve();
      this.#seen.add(activity.id);
      if (this.#seen.size > SEEN_MAX) this.#seen.delete(this.#seen.values().next().value!);
    }
    const asked = askedOf(activity, this.#config.users);
    if (!asked) return Promise.resolve();
    const key = `${asked.conversation}:${asked.user}`;
    const run = (this.#queues.get(key) ?? Promise.resolve()).then(async () => {
      let reply: string;
      try { reply = await this.#conversations.ask(key, asked.text); }
      catch (error) {
        this.#log(`bot unreachable: ${error instanceof Error ? error.name : "error"}`);
        reply = "I couldn't reach Unelora. Try again in a moment.";
      }
      await this.#reply(service, activity, reply);
    }).catch((error: unknown) => this.#log(error instanceof Error ? error.message : String(error)));
    this.#queues.set(key, run);
    void run.finally(() => { if (this.#queues.get(key) === run) this.#queues.delete(key); });
    return run;
  }

  /** The answer to one HTTP request: 200 at once for a checked activity, whose reply follows on its own. */
  async receive(req: IncomingMessage): Promise<{ status: number; work?: Promise<void> }> {
    if (req.method !== "POST" || new URL(req.url ?? "/", "http://bridge").pathname !== "/api/messages") return { status: 404 };
    let raw = "";
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > BODY_MAX) return { status: 413 };
    }
    let activity: Activity;
    try { activity = JSON.parse(raw) as Activity; } catch { return { status: 400 }; }
    const service = trustedServiceUrl(activity.serviceUrl);
    if (!service) return { status: 401 };
    if (!(await this.#check.valid(req.headers.authorization, activity.serviceUrl).catch(() => false))) return { status: 401 };
    return { status: 200, work: this.handle(activity, service) };
  }

  listen(): Server {
    const server = createServer((req, res) => {
      this.receive(req).then(({ status }) => { res.writeHead(status).end(); }, () => { res.writeHead(500).end(); });
    });
    server.listen(this.#config.port);
    return server;
  }
}

if (import.meta.main) {
  try {
    const config = readConfig(process.env);
    const server = new TeamsBridge(config).listen();
    for (const name of ["SIGINT", "SIGTERM"] as const) process.once(name, () => server.close());
    console.log(`Teams bridge listening on port ${config.port}`);
  } catch (error) { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; }
}
