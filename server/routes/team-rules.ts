// Team rules (server/team-rules.ts): list, add, change and remove them, and try an action against them.
//
// Security: none of these paths is in CLIENT_ALLOW (server/request-auth.ts), so only the owner and admins reach them.
import { TeamRuleError, type TeamRules } from "../team-rules.ts";
import { PASS, type RouteHandler } from "./table.ts";

const ONE = /^\/api\/team-rules\/(r[0-9a-z]{6,20})$/;

export function createTeamRuleRoutes(rules: TeamRules): RouteHandler {
  return async ({ req, res, path, method, json, readBody }) => {
    if (!path.startsWith("/api/team-rules")) return PASS;
    try {
      if (path === "/api/team-rules") {
        if (method === "GET") return json(res, 200, { rules: rules.list() });
        if (method === "POST") return json(res, 201, { rule: rules.add(await readBody(req, 16_000)) });
        return json(res, 405, { error: "use GET or POST" });
      }
      if (path === "/api/team-rules/what-if" && method === "POST") return json(res, 200, { verdict: rules.whatIf(await readBody(req, 16_000)) });
      const one = ONE.exec(path);
      if (one) {
        if (method === "PUT") { const rule = rules.update(one[1]!, await readBody(req, 16_000)); return rule ? json(res, 200, { rule }) : json(res, 404, { error: "no such rule" }); }
        if (method === "DELETE") return rules.remove(one[1]!) ? json(res, 200, { removed: true }) : json(res, 404, { error: "no such rule" });
        return json(res, 405, { error: "use PUT or DELETE" });
      }
      return PASS;
    } catch (error) {
      if (error instanceof TeamRuleError) return json(res, error.status, { error: error.message });
      throw error;
    }
  };
}
