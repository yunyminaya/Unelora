// Telegram (server/telegram-links.ts): link a bot to a Telegram bot by its token, read its state, unlink it.
//
// Security: none of these paths is in CLIENT_ALLOW (server/request-auth.ts), so only the owner and admins reach them.
// The POST body carries the Telegram bot token: it is never echoed back, only its username.
import { TelegramLinkError, type TelegramLinks } from "../telegram-links.ts";
import { PASS, type RouteHandler } from "./table.ts";

const BOT = /^\/api\/telegram\/bots\/([\w-]{1,128})$/;

export function createTelegramRoutes(links: TelegramLinks): RouteHandler {
  return async ({ req, res, path, method, json, readBody }) => {
    if (!path.startsWith("/api/telegram")) return PASS;
    const bot = BOT.exec(path);
    if (!bot) return PASS;
    const botId = bot[1]!;
    try {
      if (method === "GET") return json(res, 200, links.view(botId));
      if (method === "POST") return json(res, 200, await links.link(botId, await readBody(req, 4_000)));
      if (method === "DELETE") return (await links.unlink(botId)) ? json(res, 200, links.view(botId)) : json(res, 404, { error: "not linked" });
      return json(res, 405, { error: "use GET, POST or DELETE" });
    } catch (error) {
      if (error instanceof TelegramLinkError) return json(res, error.status, { error: error.message });
      const status = (error as { status?: unknown })?.status;
      if (typeof status === "number" && status >= 400 && status < 500) return json(res, status, { error: error instanceof Error ? error.message : "bad request" });
      throw error;
    }
  };
}
