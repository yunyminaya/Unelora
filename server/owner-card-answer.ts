// Answering a bot's permission card from the owner's own chat (server/whatsapp-links.ts), through the app's own answer
// route, so every check the app makes on a press of Allow or Deny is made here too.
// Security: only ordinary permission cards are answerable this way. A card with its own request kind (team setup, MCP
// servers, settings, access, routines, skills, your computer…) is held for the owner in the app, where the route's
// owner-in-person review applies; the one exception is a request to send something (outboundRequest), which is an
// ordinary permission with a preview.
import type { IncomingMessage, ServerResponse } from "node:http";

import { json } from "./harness/http.ts";
import type { RouteHandler } from "./routes/pass.ts";
import type { Message } from "./store.ts";
import type { PendingApproval } from "./whatsapp-links.ts";

const IN_PERSON_ONLY = new Set(["lendingLift", "yourComputer", "computerAsk", "quotaSwitch", "approvalScope", "fixedOptions", "waitRequest", "accessRequest", "appSettingRequest"]);

type Card = NonNullable<Message["card"]>;

export function answerableFromChat(card: Card): boolean {
  if (card.requestType !== "permission" || !card.requestId) return false;
  return !Object.entries(card).some(([key, value]) => value !== undefined && value !== false && (IN_PERSON_ONLY.has(key) || (key.endsWith("Request") && key !== "outboundRequest")));
}

/** The card this thread waits on: the last one asked and not yet answered, dismissed or expired. */
export function pendingApprovalIn(lines: readonly Message[]): PendingApproval | null {
  const line = lines.findLast((one) => one.card?.requestId !== undefined && !one.card.answered && !one.card.dismissed && !one.card.expired);
  const card = line?.card;
  if (!card?.requestId) return null;
  return { requestId: card.requestId, title: card.title ?? "", detail: card.subtitle ?? "", answerable: answerableFromChat(card) };
}

/** Allow or Deny through the answer route, as the server's owner; true when the route took it. */
export async function answerThroughRoute(route: RouteHandler, threadId: string, requestId: string, allow: boolean): Promise<boolean> {
  let status = 0;
  const res = {
    headersSent: false,
    writableEnded: false,
    statusCode: 200,
    setHeader() { return res; },
    getHeader() { return undefined; },
    writeHead(code: number) { status = code; res.headersSent = true; return res; },
    write() { return true; },
    end() { if (!status) status = res.statusCode; res.writableEnded = true; return res; },
    on() { return res; },
    once() { return res; },
  };
  const path = `/api/threads/${threadId}/respond`;
  const body = { requestId, behavior: allow ? "allow" : "deny" };
  await route({
    req: { headers: {}, method: "POST", url: path } as unknown as IncomingMessage,
    res: res as unknown as ServerResponse,
    url: new URL(`http://127.0.0.1${path}`),
    path,
    method: "POST",
    auth: { kind: "loopback", scopes: ["admin", "client"] },
    json,
    readBody: (async () => body) as never,
  });
  return status >= 200 && status < 300;
}
