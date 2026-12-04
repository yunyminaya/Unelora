// Phone lines (server/phone-lines.ts): connect a Twilio account, list its numbers, give one to a bot, take it back.
//
// Security: none of these paths is in CLIENT_ALLOW (server/request-auth.ts), so only the owner and admins reach them. The
// account's auth token goes in and never comes back out.
import { PhoneLineError, type PhoneLines } from "../phone-lines.ts";
import { PASS, type RouteHandler } from "./table.ts";

const BOT = /^\/api\/phone-lines\/bots\/([\w-]{1,128})$/;
const NUMBER = /^\/api\/phone-lines\/numbers\/(PN[0-9a-f]{32})$/;

export function createPhoneLineRoutes(lines: PhoneLines): RouteHandler {
  return async ({ req, res, path, method, json, readBody }) => {
    if (!path.startsWith("/api/phone-lines")) return PASS;
    try {
      if (path === "/api/phone-lines" && method === "GET") return json(res, 200, lines.view());
      if (path === "/api/phone-lines/account") {
        if (method === "PUT") { await lines.connect(await readBody(req, 4_000)); return json(res, 200, lines.view()); }
        if (method === "DELETE") { await lines.disconnect(); return json(res, 200, lines.view()); }
        return json(res, 405, { error: "use PUT or DELETE" });
      }
      if (path === "/api/phone-lines/numbers" && method === "GET") return json(res, 200, { numbers: await lines.numbers() });
      const bot = BOT.exec(path);
      if (bot) {
        if (method === "GET") return json(res, 200, { lines: lines.linesOf(bot[1]!) });
        if (method === "PUT") return json(res, 200, { line: await lines.assign(bot[1]!, await readBody(req, 64_000)) });
        return json(res, 405, { error: "use GET or PUT" });
      }
      const number = NUMBER.exec(path);
      if (number && method === "DELETE") return (await lines.release(number[1]!)) ? json(res, 200, { released: true }) : json(res, 404, { error: "no such line" });
      return PASS;
    } catch (error) {
      if (error instanceof PhoneLineError) return json(res, error.status, { error: error.message });
      const status = (error as { status?: unknown })?.status;
      if (typeof status === "number" && status >= 400 && status < 500) return json(res, status, { error: error instanceof Error ? error.message : "bad request" });
      throw error;
    }
  };
}
