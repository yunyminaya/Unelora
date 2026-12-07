import { request as httpRequest } from "node:http";
import { PASS, type RouteHandler } from "./table.ts";

/** Hands /api/voice/* to the voice service on `socketPath`, with the caller's own credentials, so a desktop that reaches Unelora directly hears the same natural voice the phone gets through the web front. */
export function createVoiceProxyRoute(socketPath: string): RouteHandler {
  return async ({ req, res, path, json }) => {
    if (!path.startsWith("/api/voice/")) return PASS;
    const headers = { ...req.headers };
    delete headers.connection;
    await new Promise<void>((resolve) => {
      const upstream = httpRequest({ socketPath, path: req.url ?? path, method: req.method, headers }, (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(res);
        answer.on("end", resolve);
        answer.on("error", () => { res.destroy(); resolve(); });
      });
      upstream.on("error", () => { if (!res.headersSent) json(res, 503, { state: "off" }); resolve(); });
      res.on("close", () => upstream.destroy());
      req.pipe(upstream);
    });
  };
}
