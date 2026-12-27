// Stand-in for the Unelora build that carries /api/voice: the same routes, beside the running server, until it is updated.
import { createServer, request as httpRequest, type IncomingMessage } from "node:http";
import { chmodSync, existsSync, unlinkSync } from "node:fs";
import { NaturalVoice } from "../../server/voice/natural-voice.ts";
import { createVoiceRoutes } from "../../server/routes/voice.ts";
import { RememberedPermission } from "../../server/voice/remembered-permission.ts";
import { PASS } from "../../server/routes/table.ts";

const SOCKET = process.env.VOICE_SOCKET ?? "/run/unelora/voice.sock";
const UNELORA = process.env.UNELORA_SOCKET ?? "/run/unelora/http.sock";
// Spanish stays loaded (and is loaded again if it stops); English loads when a call asks for it. Both at once
// overran the container's memory and the kernel killed one mid-call.
const voice = new NaturalVoice({ dataDir: process.env.VOICE_DATA_DIR ?? "/data/.unelora", keep: ["es"], idleMs: 3 * 60_000 });
setInterval(() => voice.warm("es"), 60_000).unref();
const routes = createVoiceRoutes(voice);

const permission = new RememberedPermission(asksUnelora);

/** The running Unelora decides who may use the voice: the same session that may see calls. */
function asksUnelora(headers: Record<string, string>): Promise<boolean | null> {
  return new Promise((resolve) => {
    const check = httpRequest({ socketPath: UNELORA, path: "/api/live/call", method: "GET", headers }, (res) => {
      res.resume();
      resolve(res.statusCode === 200 ? true : res.statusCode === 401 || res.statusCode === 403 ? false : null);
    });
    check.on("error", () => resolve(null));
    check.setTimeout(15_000, () => { check.destroy(); resolve(null); });
    check.end();
  });
}

function authorized(req: IncomingMessage): Promise<boolean> {
  const headers: Record<string, string> = {};
  for (const name of ["authorization", "cookie", "x-openmausbot-companion", "x-openmausbot-companion-device", "host", "x-forwarded-proto"]) {
    const value = req.headers[name];
    if (typeof value === "string") headers[name] = value;
  }
  return permission.allows(headers);
}

function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let size = 0; const parts: Buffer[] = [];
    req.on("data", (chunk: Buffer) => { size += chunk.length; if (size > 16_384) { req.destroy(); reject(new Error("too large")); } else parts.push(chunk); });
    req.on("end", () => { try { resolve(JSON.parse(Buffer.concat(parts).toString("utf8"))); } catch (error) { reject(error); } });
    req.on("error", reject);
  });
}

const json = (res: import("node:http").ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body));
};

const server = createServer(async (req, res) => {
  const path = (req.url ?? "/").split("?")[0]!;
  const began = Date.now();
  res.on("finish", () => console.log(`[voice] ${req.method} ${path} ${res.statusCode} ${Date.now() - began} ms`));
  if (!(await authorized(req))) return json(res, 401, { error: "Pair this device first." });
  const out = await routes({ req, res, path, method: req.method ?? "GET", auth: {} as never, json, readBody } as never).catch(() => json(res, 500, { error: "voice failed" }));
  if (out === PASS && !res.headersSent) json(res, 404, { error: "not found" });
});
if (existsSync(SOCKET)) unlinkSync(SOCKET);
server.listen(SOCKET, () => { chmodSync(SOCKET, 0o666); console.log(`[voice] listening on ${SOCKET}`); voice.warm("es"); });
for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => { voice.stop(); server.close(); process.exit(0); });
