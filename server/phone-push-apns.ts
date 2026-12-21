// Closed-app alerts sent by this server straight to Apple, for a self-hosted server whose owner holds the app's APNs key.
// The key file stays on this server and is read only here; it is never logged, sent to a phone or written elsewhere.
import { createPrivateKey, sign, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import { connect, constants, type ClientHttp2Session } from "node:http2";

import {
  APNS_TOKEN,
  PHONE_PUSH_RELAY_PATHS,
  PHONE_PUSH_WIRE_VERSION,
  PUSH_ID,
  PUSH_RELAY_ERRORS,
  PUSH_TITLE_MAX,
  type ApnsEnvironment,
  type PushRelaySendRequest,
} from "../shared/phone-push.ts";

/** `OMB_APNS_KEY_FILE` (the .p8 from the Apple Developer account), `OMB_APNS_KEY_ID`, `OMB_APNS_TEAM_ID`; optionally
 * `OMB_APNS_BUNDLE_ID` and `OMB_APNS_ENVIRONMENTS` (`production`, `sandbox` or both, comma-separated). */
export const APNS_ENV = {
  keyFile: "OMB_APNS_KEY_FILE",
  keyId: "OMB_APNS_KEY_ID",
  teamId: "OMB_APNS_TEAM_ID",
  bundleId: "OMB_APNS_BUNDLE_ID",
  environments: "OMB_APNS_ENVIRONMENTS",
} as const;
export const APNS_BUNDLE_DEFAULT = "com.unelora.mobile";

export const APNS_HOSTS: Record<ApnsEnvironment, string> = {
  production: "https://api.push.apple.com",
  sandbox: "https://api.sandbox.push.apple.com",
};

/** Apple wants a provider token renewed no more often than every 20 minutes and at least every 60. */
const TOKEN_WINDOW_MS = 50 * 60_000;
const EXPIRATION_SECONDS = 24 * 60 * 60;
const TIMEOUT_MS = 10_000;
const KEY_OR_TEAM_ID = /^[A-Z0-9]{10}$/;
const BUNDLE_ID = /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;
const COLLAPSE_ID = /^[A-Za-z0-9._:-]{1,64}$/;
/** Apple's reasons for a token that will never take a push for this app again. */
const DEAD_TOKEN_REASONS = new Set(["BadDeviceToken", "DeviceTokenNotForTopic", "Unregistered"]);
const NEEDS_YOU = new Set(["approval", "question", "sign-in"]);
/** The notification categories the iPhone app registers, for their action buttons. */
const CATEGORY: Record<string, string> = { approval: "UNELORA_APPROVAL", question: "UNELORA_QUESTION" };
const CATEGORY_UPDATE = "UNELORA_UPDATE";

export interface DirectApnsConfig {
  keyId: string;
  teamId: string;
  bundleId: string;
  key: KeyObject;
  environments: ReadonlySet<ApnsEnvironment>;
}

export interface DirectApnsAccess {
  apns: DirectApnsConfig;
}

export interface ApnsAnswer {
  status: number;
  code?: string;
}

/** One HTTP/2 POST to Apple: the status and the body text. Throws when Apple cannot be reached. */
export type ApnsTransport = (host: string, path: string, headers: Record<string, string>, body: string) => Promise<{ status: number; body: string }>;

/** The direct APNs settings from the environment, or null when any is missing or malformed. */
export function directApnsAccess(env: NodeJS.ProcessEnv): DirectApnsAccess | null {
  const keyFile = env[APNS_ENV.keyFile]?.trim();
  const keyId = env[APNS_ENV.keyId]?.trim() ?? "";
  const teamId = env[APNS_ENV.teamId]?.trim() ?? "";
  const bundleId = env[APNS_ENV.bundleId]?.trim() || APNS_BUNDLE_DEFAULT;
  if (!keyFile || !KEY_OR_TEAM_ID.test(keyId) || !KEY_OR_TEAM_ID.test(teamId) || bundleId.length > 155 || !BUNDLE_ID.test(bundleId)) return null;
  const listed = (env[APNS_ENV.environments]?.trim() || "production,sandbox").split(",").map((value) => value.trim());
  if (!listed.every((value): value is ApnsEnvironment => value === "production" || value === "sandbox")) return null;
  let key: KeyObject;
  try {
    key = createPrivateKey({ key: readFileSync(keyFile, "utf8"), format: "pem" });
  } catch {
    return null;
  }
  if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") return null;
  return { apns: { keyId, teamId, bundleId, key, environments: new Set(listed) } };
}

let cachedToken: { config: DirectApnsConfig; window: number; jwt: string } | null = null;

/** The ES256 provider token Apple takes in `authorization`, reused for the whole of its window. */
export function apnsProviderToken(config: DirectApnsConfig, now = Date.now()): string {
  const window = Math.floor(now / TOKEN_WINDOW_MS);
  if (cachedToken?.config === config && cachedToken.window === window) return cachedToken.jwt;
  const header = Buffer.from(JSON.stringify({ alg: "ES256", kid: config.keyId })).toString("base64url");
  const claims = Buffer.from(JSON.stringify({ iss: config.teamId, iat: Math.floor((window * TOKEN_WINDOW_MS) / 1_000) })).toString("base64url");
  const signature = sign("sha256", Buffer.from(`${header}.${claims}`), { key: config.key, dsaEncoding: "ieee-p1363" }).toString("base64url");
  const jwt = `${header}.${claims}.${signature}`;
  cachedToken = { config, window, jwt };
  return jwt;
}

/** The alert Apple shows: the title only. `body` carries the ids the app opens when tapped; `omb` repeats it for
 * builds that read that key. */
export function apnsAlertPayload(request: PushRelaySendRequest) {
  const { notification } = request;
  const data = {
    v: PHONE_PUSH_WIRE_VERSION,
    kind: notification.kind,
    botId: notification.botId,
    botName: notification.botName,
    threadId: notification.threadId,
    ...(notification.roomId && notification.roomName ? { roomId: notification.roomId, roomName: notification.roomName } : {}),
    ...(request.pairing ? { pairing: request.pairing } : {}),
  };
  return {
    aps: {
      alert: { title: notification.title },
      sound: "default",
      "thread-id": notification.threadId,
      category: CATEGORY[notification.kind] ?? CATEGORY_UPDATE,
      "interruption-level": NEEDS_YOU.has(notification.kind) ? "time-sensitive" : "active",
    },
    omb: data,
    body: data,
  };
}

function sendRequest(body: unknown): PushRelaySendRequest | null {
  if (!body || typeof body !== "object") return null;
  const { token, notification, collapseId } = body as Record<string, unknown>;
  if (typeof token !== "string" || !APNS_TOKEN.test(token)) return null;
  if (collapseId !== undefined && (typeof collapseId !== "string" || !COLLAPSE_ID.test(collapseId))) return null;
  if (!notification || typeof notification !== "object") return null;
  const { kind, title, botId, botName, threadId } = notification as Record<string, unknown>;
  if (typeof kind !== "string" || typeof title !== "string" || !title || [...title].length > PUSH_TITLE_MAX) return null;
  if (typeof botId !== "string" || !PUSH_ID.test(botId) || typeof threadId !== "string" || !PUSH_ID.test(threadId) || typeof botName !== "string") return null;
  return body as PushRelaySendRequest;
}

/** Answers the relay's register, unregister and send calls itself, in the relay's own terms, so PhonePush treats a
 * direct server like any other: 410 `push_device_unregistered` forgets the phone, `push_unavailable` pauses, 429 waits
 * on that phone, 5xx or null retries. Live Activity updates are not carried (501). */
export async function directApnsRelay(
  access: DirectApnsAccess,
  path: string,
  body: unknown,
  transport: ApnsTransport = http2Transport,
  environmentOf: (token: string) => ApnsEnvironment | undefined = () => undefined,
  now = Date.now(),
): Promise<ApnsAnswer | null> {
  if (path === PHONE_PUSH_RELAY_PATHS.register || path === PHONE_PUSH_RELAY_PATHS.unregister) return { status: 200 };
  if (path !== PHONE_PUSH_RELAY_PATHS.send) return { status: 501 };
  const request = sendRequest(body);
  if (!request) return { status: 400 };
  const config = access.apns;
  const environment = environmentOf(request.token) ?? "production";
  if (!config.environments.has(environment)) return { status: 503, code: PUSH_RELAY_ERRORS.unavailable };
  const headers: Record<string, string> = {
    authorization: `bearer ${apnsProviderToken(config, now)}`,
    "apns-topic": config.bundleId,
    "apns-push-type": "alert",
    "apns-priority": "10",
    "apns-expiration": String(Math.floor(now / 1_000) + EXPIRATION_SECONDS),
    ...(request.collapseId ? { "apns-collapse-id": request.collapseId } : {}),
    "content-type": "application/json",
  };
  let answer: { status: number; body: string };
  try {
    answer = await transport(APNS_HOSTS[environment], `/3/device/${request.token}`, headers, JSON.stringify(apnsAlertPayload(request)));
  } catch {
    return null;
  }
  if (answer.status === 200) return { status: 200 };
  let reason = "";
  try {
    const parsed = JSON.parse(answer.body) as { reason?: unknown };
    if (typeof parsed.reason === "string") reason = parsed.reason;
  } catch { /* Apple sends no body on some errors */ }
  if (answer.status === 410 || DEAD_TOKEN_REASONS.has(reason)) return { status: 410, code: PUSH_RELAY_ERRORS.unregistered };
  if (answer.status === 403) return { status: 503, code: PUSH_RELAY_ERRORS.unavailable };
  return { status: answer.status };
}

const sessions = new Map<string, ClientHttp2Session>();

function session(host: string): ClientHttp2Session {
  const open = sessions.get(host);
  if (open && !open.closed && !open.destroyed) return open;
  const created = connect(host);
  created.on("error", () => created.destroy());
  created.on("close", () => { if (sessions.get(host) === created) sessions.delete(host); });
  created.setTimeout(5 * 60_000, () => created.close());
  created.unref();
  sessions.set(host, created);
  return created;
}

/** Apple takes pushes over HTTP/2 only, so this is node:http2 rather than fetch. One session per host is kept. */
export const http2Transport: ApnsTransport = (host, path, headers, body) => new Promise((resolve, reject) => {
  const stream = session(host).request({ [constants.HTTP2_HEADER_METHOD]: "POST", [constants.HTTP2_HEADER_PATH]: path, ...headers });
  const chunks: Buffer[] = [];
  let status = 0;
  stream.setTimeout(TIMEOUT_MS, () => stream.close(constants.NGHTTP2_CANCEL));
  stream.on("response", (responseHeaders) => { status = Number(responseHeaders[constants.HTTP2_HEADER_STATUS]); });
  stream.on("data", (chunk: Buffer) => chunks.push(chunk));
  stream.on("end", () => (status ? resolve({ status, body: Buffer.concat(chunks).toString("utf8") }) : reject(new Error("no answer from Apple"))));
  stream.on("close", () => reject(new Error("Apple closed the stream")));
  stream.on("error", reject);
  stream.end(body);
});
