// /api/phone/senses: the owner's phone shares what its sensors read (PUT) or takes it back (DELETE). Owner devices
// only: it is health and location data, so this route is not in CLIENT_ALLOW and needs the admin scope.
import { sensesSchema, type PhoneSenses } from "../phone-senses.ts";
import { PASS, type RouteContext, type RouteHandler } from "./table.ts";

export const PHONE_SENSES_ROUTE = "/api/phone/senses";

export function createPhoneSensesRoutes(senses: PhoneSenses): RouteHandler {
  return async ({ req, res, path, method, json, readBody }: RouteContext): Promise<typeof PASS | void> => {
    if (path !== PHONE_SENSES_ROUTE) return PASS;
    res.setHeader("Cache-Control", "no-store");
    if (method === "DELETE") { senses.forget(); return json(res, 200, { ok: true }); }
    if (method !== "PUT") return json(res, 405, { error: "Method not allowed" });
    if (!/^application\/json\b/i.test(String(req.headers["content-type"] ?? ""))) return json(res, 415, { error: "JSON required" });
    const parsed = sensesSchema.safeParse(await readBody(req, 32_768).catch(() => undefined));
    if (!parsed.success) return json(res, 400, { error: "Invalid senses" });
    senses.record(parsed.data);
    return json(res, 200, { ok: true });
  };
}
