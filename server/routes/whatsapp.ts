// WhatsApp by QR (server/whatsapp-links.ts): start linking a bot, read its QR and state, unlink it.
//
// Security: none of these paths is in CLIENT_ALLOW (server/request-auth.ts), so only the owner and admins reach them.
// Who a link answers (its customer list, never-answer list and the numbers waiting to be sorted) is read and changed here too.
// The QR is a one-time pairing payload for this device: whoever scans it first links their WhatsApp.
import { WhatsAppLinkError, type WhatsAppLinks } from "../whatsapp-links.ts";
import { PASS, type RouteHandler } from "./table.ts";

const BOT = /^\/api\/whatsapp\/bots\/([\w-]{1,128})(?:\/(audience|pending))?$/;

export function createWhatsAppRoutes(links: WhatsAppLinks): RouteHandler {
  return async ({ req, res, path, method, json, readBody }) => {
    if (!path.startsWith("/api/whatsapp")) return PASS;
    const bot = BOT.exec(path);
    if (!bot) return PASS;
    const botId = bot[1]!;
    const part = bot[2];
    try {
      if (part === "audience") return method === "PUT" ? json(res, 200, links.setAudience(botId, await readBody(req, 400_000))) : json(res, 405, { error: "use PUT" });
      if (part === "pending") return method === "POST" ? json(res, 200, links.sortPending(botId, await readBody(req, 4_000))) : json(res, 405, { error: "use POST" });
      if (method === "GET") return json(res, 200, links.view(botId));
      if (method === "POST") return json(res, 200, await links.link(botId, await readBody(req, 4_000)));
      if (method === "DELETE") return (await links.unlink(botId)) ? json(res, 200, links.view(botId)) : json(res, 404, { error: "not linked" });
      return json(res, 405, { error: "use GET, POST or DELETE" });
    } catch (error) {
      if (error instanceof WhatsAppLinkError) return json(res, error.status, { error: error.message });
      const status = (error as { status?: unknown })?.status;
      if (typeof status === "number" && status >= 400 && status < 500) return json(res, status, { error: error instanceof Error ? error.message : "bad request" });
      throw error;
    }
  };
}
