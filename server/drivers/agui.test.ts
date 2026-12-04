import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import type { RuntimeEvent } from "../contracts.ts";
import { AguiDriver, readSse } from "./agui.ts";

let server: Server | undefined;
afterEach(async () => { await new Promise<void>((done) => (server ? server.close(() => done()) : done())); server = undefined; });

async function agent(handler: (body: any, req: IncomingMessage, res: ServerResponse) => void): Promise<string> {
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => handler(JSON.parse(raw || "{}"), req, res));
  });
  await new Promise<void>((done) => server!.listen(0, "127.0.0.1", done));
  return `http://127.0.0.1:${(server!.address() as AddressInfo).port}/agui`;
}

const sse = (res: ServerResponse, events: object[]) => {
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const event of events) res.write(`data: ${JSON.stringify(event)}\n\n`);
  res.end();
};

async function runTurn(url: string, environment: Record<string, string> = {}, turn: Record<string, unknown> = {}) {
  const instance = await AguiDriver.create({ instanceId: "agui-test", displayName: "Mine", enabled: true, environment, config: AguiDriver.decodeConfig({ url }) });
  const events: RuntimeEvent[] = [];
  const done = new Promise<void>((resolve) => instance.adapter.onEvent((event) => { events.push(event); if (event.type === "turn.completed") resolve(); }));
  await instance.adapter.sendTurn({ threadId: "t1", text: "hola", ...turn } as never);
  await done;
  await instance.dispose();
  return events;
}

describe("AG-UI agent", () => {
  it("accepts HTTPS or a local endpoint only, and no secret in the URL", () => {
    expect(() => AguiDriver.decodeConfig({ url: "http://example.com/agui" })).toThrow("HTTPS");
    expect(() => AguiDriver.decodeConfig({ url: "https://user:pw@example.com/agui" })).toThrow("AGUI_TOKEN");
    expect(() => AguiDriver.decodeConfig({})).toThrow();
    expect(AguiDriver.decodeConfig({ url: "http://localhost:8000/agui" }).url).toBe("http://localhost:8000/agui");
  });

  it("sends the conversation as a RunAgentInput and streams the reply and the agent's tool calls", async () => {
    let seen: any; let auth: string | undefined;
    const url = await agent((body, req, res) => {
      seen = body; auth = req.headers.authorization;
      sse(res, [
        { type: "RUN_STARTED", threadId: body.threadId, runId: body.runId },
        { type: "TOOL_CALL_START", toolCallId: "c1", toolCallName: "search" },
        { type: "TOOL_CALL_ARGS", toolCallId: "c1", delta: "{\"q\":\"x\"}" },
        { type: "TOOL_CALL_END", toolCallId: "c1" },
        { type: "TOOL_CALL_RESULT", toolCallId: "c1", messageId: "r1", content: "3 results" },
        { type: "TEXT_MESSAGE_START", messageId: "m1", role: "assistant" },
        { type: "TEXT_MESSAGE_CONTENT", messageId: "m1", delta: "Hola, " },
        { type: "TEXT_MESSAGE_CONTENT", messageId: "m1", delta: "Yuny" },
        { type: "TEXT_MESSAGE_END", messageId: "m1" },
        { type: "RUN_FINISHED", threadId: body.threadId, runId: body.runId },
      ]);
    });
    const events = await runTurn(url, { AGUI_TOKEN: "fixture-token" }, { system: "Eres útil.", transcript: [{ role: "user", text: "antes" }, { role: "assistant", text: "vale" }] });
    expect(auth).toBe("Bearer fixture-token");
    expect(seen.threadId).toBe("t1");
    expect(seen.messages.map((m: any) => [m.role, m.content])).toEqual([["system", "Eres útil."], ["user", "antes"], ["assistant", "vale"], ["user", "hola"]]);
    expect(events.filter((e) => e.type === "content.delta").map((e: any) => e.delta).join("")).toBe("Hola, Yuny");
    expect(events).toContainEqual(expect.objectContaining({ type: "item.started", itemType: "tool", title: "search" }));
    expect(events).toContainEqual(expect.objectContaining({ type: "item.completed", itemType: "tool", ok: true, output: "3 results" }));
    expect(events).toContainEqual(expect.objectContaining({ type: "item.completed", itemType: "assistant_text", text: "Hola, Yuny" }));
    expect(events.at(-1)).toMatchObject({ type: "turn.completed", ok: true });
  });

  it("reports the agent's error and an HTTP refusal as a failed turn", async () => {
    let url = await agent((_body, _req, res) => sse(res, [{ type: "RUN_STARTED" }, { type: "RUN_ERROR", message: "no quota" }]));
    let events = await runTurn(url);
    expect(events).toContainEqual(expect.objectContaining({ type: "runtime.error", message: "no quota" }));
    expect(events.at(-1)).toMatchObject({ type: "turn.completed", ok: false });
    await new Promise<void>((done) => server!.close(() => done())); server = undefined;
    url = await agent((_body, _req, res) => { res.writeHead(401); res.end(); });
    events = await runTurn(url);
    expect(events).toContainEqual(expect.objectContaining({ type: "runtime.error", message: expect.stringContaining("401") }));
  });

  it("stops a running turn when asked", async () => {
    const url = await agent((_body, _req, res) => { res.writeHead(200, { "content-type": "text/event-stream" }); res.write(`data: ${JSON.stringify({ type: "RUN_STARTED" })}\n\n`); });
    const instance = await AguiDriver.create({ instanceId: "agui-stop", displayName: undefined, enabled: true, environment: {}, config: AguiDriver.decodeConfig({ url }) });
    const events: RuntimeEvent[] = [];
    const done = new Promise<void>((resolve) => instance.adapter.onEvent((event) => { events.push(event); if (event.type === "turn.completed") resolve(); }));
    const { turnId } = await instance.adapter.sendTurn({ threadId: "t2", text: "espera" } as never);
    await new Promise((r) => setTimeout(r, 100));
    await instance.adapter.interruptTurn("t2", turnId);
    await done;
    expect(events.at(-1)).toMatchObject({ type: "turn.completed", ok: false, stopReason: "interrupted" });
    expect(events.some((e) => e.type === "runtime.error")).toBe(false);
    server!.closeAllConnections();
    await instance.dispose();
  });

  it("reads multi-line and CRLF server-sent events and skips what is not JSON", async () => {
    const body = new Response("data: {\"type\":\"A\",\r\ndata: \"x\":1}\r\n\r\n: comment\n\ndata: not json\n\ndata: {\"type\":\"B\"}").body!;
    const out = [];
    for await (const event of readSse(body)) out.push(event);
    expect(out).toEqual([{ type: "A", x: 1 }, { type: "B" }]);
  });
});
