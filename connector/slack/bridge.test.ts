import { createServer, type Server } from "node:http";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocketServer, type WebSocket as ServerSocket } from "ws";

import { SlackBridge, askedOf, readConfig, slackText, type BridgeConfig, type SlackEvent } from "./bridge.ts";

const closers: Array<() => void> = [];
afterEach(() => { for (const close of closers.splice(0)) close(); });

const ENV = {
  SLACK_APP_TOKEN: "xapp-1", SLACK_BOT_TOKEN: "xoxb-1", UNELORA_BOT_KEY: "k".repeat(32), SLACK_ALLOWED_USERS: "U1, U2",
  UNELORA_BOT_URL: "https://a.example/hooks/api/bots/b1/messages", UNELORA_SLACK_STATE: "/tmp/x.json",
};
const mention = (text: string, more: Partial<SlackEvent> = {}): SlackEvent => ({ type: "app_mention", user: "U1", channel: "C1", ts: "1.1", text: `<@UBOT> ${text}`, ...more });

async function fakes(answers: Array<{ status: number; body: unknown }>) {
  const posted: Array<Record<string, unknown>> = [], asked: Array<{ method: string; url: string; key: string | undefined; body: any }> = [], acks: string[] = [];
  const sockets = new Set<ServerSocket>();
  const server: Server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : undefined;
    const reply = (status: number, value: unknown) => { res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value)); };
    if (req.url === "/api/apps.connections.open") return reply(200, { ok: req.headers.authorization === "Bearer xapp-1", url: `ws://127.0.0.1:${port()}/socket` });
    if (req.url === "/api/chat.postMessage") { posted.push(body); return reply(200, { ok: true }); }
    asked.push({ method: req.method!, url: req.url!, key: req.headers.authorization, body });
    const next = answers.shift() ?? { status: 500, body: {} };
    return reply(next.status, next.body);
  });
  const port = () => (server.address() as AddressInfo).port;
  new WebSocketServer({ server }).on("connection", (socket) => { sockets.add(socket); socket.on("message", (data) => acks.push(JSON.parse(String(data)).envelope_id)); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const folder = mkdtempSync(join(tmpdir(), "slack-bridge-"));
  closers.push(() => { for (const socket of sockets) socket.terminate(); server.close(); server.closeAllConnections(); rmSync(folder, { recursive: true, force: true }); });
  const config: BridgeConfig = { appToken: "xapp-1", botToken: "xoxb-1", botKey: "k".repeat(32), users: ["U1", "U2"], botUrl: `http://127.0.0.1:${port()}/hooks/api/bots/b1/messages`, stateFile: join(folder, "state", "threads.json"), slackApi: `http://127.0.0.1:${port()}/api` };
  const bridge = () => new SlackBridge(config, { log: () => {}, readEveryMs: 5 });
  return { posted, asked, acks, sockets, config, bridge };
}

describe("settings", () => {
  it("needs every value, and people by name", () => {
    expect(readConfig(ENV).users).toEqual(["U1", "U2"]);
    for (const name of Object.keys(ENV)) expect(() => readConfig({ ...ENV, [name]: "" })).toThrow(name);
    expect(() => readConfig({ ...ENV, SLACK_ALLOWED_USERS: "*" })).toThrow("SLACK_ALLOWED_USERS");
    expect(() => readConfig({ ...ENV, UNELORA_BOT_URL: "http://a.example/hooks/api/bots/b1/messages" })).toThrow("HTTPS");
  });

  it("never repeats a token in an error", () => {
    expect(() => readConfig({ ...ENV, SLACK_BOT_TOKEN: "xoxp-private" })).toThrow(expect.not.objectContaining({ message: expect.stringContaining("private") }));
  });
});

describe("which messages are for the bot", () => {
  it("takes mentions and direct messages from people on the list", () => {
    expect(askedOf(mention("a &lt;b&gt; &amp;amp;"), ["U1"])).toEqual({ channel: "C1", thread: "1.1", text: "a <b> &amp;", user: "U1" });
    expect(askedOf({ type: "message", channel_type: "im", user: "U1", channel: "D1", ts: "2", text: "hola" }, ["U1"])?.text).toBe("hola");
  });

  it.each([
    ["someone else", mention("x", { user: "U9" })], ["a bot", mention("x", { bot_id: "B1" })], ["an edit", mention("x", { subtype: "message_changed" })],
    ["channel talk", mention("x", { type: "message", channel_type: "channel" })], ["nothing said", mention("")],
  ])("leaves %s alone", (_name, event) => { expect(askedOf(event, ["U1"])).toBeNull(); });
});

it("a reply can notify nobody and is cut whole", () => {
  expect(slackText("<!channel> & <@U1>")).toBe("&lt;!channel&gt; &amp; &lt;@U1&gt;");
  expect(slackText("&".repeat(5_000))).toMatch(/&amp;…$/);
});

describe("a conversation", () => {
  it("answers in the Slack thread, keeps its Unelora thread across restarts and runs an event once", async () => {
    const fx = await fakes([{ status: 200, body: { reply: "Hola", thread: "t1" } }, { status: 200, body: { reply: "Otra", thread: "t1" } }]);
    const first = fx.bridge();
    await first.handle({ payload: { event_id: "E1", event: mention("uno") } });
    await first.handle({ payload: { event_id: "E1", event: mention("uno") } });
    await fx.bridge().handle({ payload: { event_id: "E2", event: mention("dos", { ts: "1.2", thread_ts: "1.1" }) } });
    expect(fx.asked.map((call) => call.body)).toEqual([{ message: "uno" }, { message: "dos", thread: "t1" }]);
    expect(fx.asked[0]!.key).toBe(`Bearer ${"k".repeat(32)}`);
    expect(fx.posted).toEqual(["Hola", "Otra"].map((text) => ({ channel: "C1", thread_ts: "1.1", text, unfurl_links: false, unfurl_media: false })));
    expect(readFileSync(fx.config.stateFile, "utf8")).not.toMatch(/xox|xapp|kkkk|uno/);
    if (process.platform !== "win32") expect(statSync(fx.config.stateFile).mode & 0o777).toBe(0o600);
  });

  it("keeps two people in one channel thread apart", async () => {
    const fx = await fakes([{ status: 200, body: { reply: "a", thread: "t1" } }, { status: 200, body: { reply: "b", thread: "t2" } }]);
    const bridge = fx.bridge();
    await bridge.handle({ payload: { event: mention("uno") } });
    await bridge.handle({ payload: { event: mention("dos", { user: "U2", thread_ts: "1.1" }) } });
    expect(fx.asked[1]!.body).toEqual({ message: "dos" });
  });

  it("waits for long work, starts over when its thread is gone and says when an approval is needed", async () => {
    const fx = await fakes([
      { status: 202, body: { thread: "t1", status: "working" } }, { status: 429, body: {} }, { status: 200, body: { reply: "Listo", thread: "t1" } },
      { status: 404, body: {} }, { status: 202, body: { thread: "t2", status: "needs_approval" } }, { status: 502, body: { error: "/secret/path" } },
    ]);
    const bridge = fx.bridge();
    for (const text of ["uno", "dos", "tres"]) await bridge.handle({ payload: { event: mention(text) } });
    expect(fx.posted.map((row) => row.text)).toEqual(["Listo", expect.stringContaining("approval"), "I couldn't answer. Open Unelora to see why."]);
    expect(fx.asked[1]).toMatchObject({ method: "GET", url: "/hooks/api/bots/b1/messages?thread=t1" });
  });

  it("acknowledges every envelope and closes when Slack asks", async () => {
    const fx = await fakes([{ status: 200, body: { reply: "Hola", thread: "t1" } }]);
    const connection = fx.bridge().connect();
    await expect.poll(() => fx.sockets.size).toBe(1);
    const [socket] = fx.sockets;
    socket!.send("not json");
    socket!.send(JSON.stringify({ type: "events_api", envelope_id: "A1", payload: { event_id: "E1", event: mention("uno") } }));
    await expect.poll(() => fx.posted.length).toBe(1);
    expect(fx.acks).toEqual(["A1"]);
    socket!.send(JSON.stringify({ type: "disconnect" }));
    await connection;
  });
});
