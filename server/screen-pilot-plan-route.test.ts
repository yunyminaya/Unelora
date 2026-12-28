import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { json, readBody } from "./harness/http.ts";
import type { RequestAuth } from "./request-auth.ts";
import { createSharedComputerRoutes } from "./routes/shared-computers.ts";
import { createUpgrades } from "./routes/upgrades.ts";
import { createScreenPilotPlans } from "./screen-pilot-plan.ts";
import { SharedComputers } from "./shared-computers.ts";

const secret = "a".repeat(64);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64");
const cleanups: Array<() => unknown> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

async function lent(answer = "click #1\ndone", spoken: Array<[string, string]> = []) {
  const computers = new SharedComputers((id) => id === "owner");
  const plans = createScreenPilotPlans({ engineOf: () => ({ seesImages: true, generateMemoryText: async () => answer }) });
  const upgrades = createUpgrades();
  const route = createSharedComputerRoutes({
    enabled: () => true, computers, sessionLive: (id) => id === "owner", environmentId: randomUUID(), cloudHomeLender: null,
    principal: () => "p_alice", personKey: () => "p_alice", power: () => null, links: null, upgrades, plans,
    say: (threadId: string, text: string) => { spoken.push([threadId, text]); },
  });
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://home.test");
    const auth = { kind: "session", session: { id: String(req.headers["x-session"]) }, scopes: ["admin", "client"], via: "bearer" } as unknown as RequestAuth;
    try { await route({ req, res, url, path: url.pathname, method: req.method ?? "GET", auth, json, readBody }); }
    catch (error) { json(res, (error as { status?: number }).status ?? 500, { error: String(error) }); }
  };
  const server: Server = createServer((req, res) => void handle(req, res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise<void>((resolve) => { computers.close(); upgrades.close(); server.closeAllConnections(); server.close(() => resolve()); }));
  const computer = { id: randomUUID(), name: "Mac", environmentId: randomUUID(), folders: [], terminal: false, computer: true };
  computers.register(computer, { session: "owner", person: "p_alice" }, secret);
  const ticket = plans.open("bot-1");
  let active = true;
  void computers.request({ computer_id: computer.id, action: "computer_call", tool_name: "get_window_state", arguments: { plan_ticket: ticket } }, "p_alice", () => active, null, { threadId: "thread-9", stop: () => {} }).catch(() => {});
  const job = (await computers.poll(computer.id, "owner", secret))!;
  const ask = (body: object, session = "owner", key = secret, action = "plan") => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/shared-computers/${computer.id}/${action}`, {
    method: "POST", headers: { "content-type": "application/json", "x-session": session, "x-omb-computer-secret": key },
    body: JSON.stringify({ jobId: job.id, task: "abre Notas", image: JPEG, elements: [], history: [], ...body }),
  });
  return { ask, end: () => { active = false; } };
}

describe("POST /api/shared-computers/:id/plan", () => {
  it("the lent Mac doing a pilot job gets the bot's orders as plain text, one per line", async () => {
    const { ask } = await lent();
    const response = await ask({});
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toMatch(/^text\/plain/);
    expect(await response.text()).toBe("click #1\ndone\n");
  });

  it("a job that ended, another job or another desktop plans nothing", async () => {
    const { ask, end } = await lent();
    expect((await ask({ jobId: randomUUID() })).status).toBe(404);
    expect((await ask({}, "owner", "b".repeat(64))).status).toBe(403);
    end();
    expect((await ask({})).status).toBe(404);
  });
});

describe("POST /api/shared-computers/:id/say", () => {
  it("what the pilot says goes to the job's conversation, to be spoken there, once and short", async () => {
    const spoken: Array<[string, string]> = [];
    const { ask, end } = await lent("done", spoken);
    expect((await ask({ text: "  Voy abriendo Notas.  " }, "owner", secret, "say")).status).toBe(200);
    expect((await ask({ text: "x".repeat(900) }, "owner", secret, "say")).status).toBe(200);
    expect(spoken).toEqual([["thread-9", "Voy abriendo Notas."], ["thread-9", "x".repeat(300)]]);
    end();
    expect((await ask({ text: "otra" }, "owner", secret, "say")).status).toBe(404);
    expect(spoken).toHaveLength(2);
  });
});
