import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

import { BotApiManager } from "../../server/bot-api.ts";
import { createBotApiHost, type BotApiHostDeps, type BotApiTurnOptions } from "../../server/bot-api-host.ts";
import { SlackBridge } from "./bridge.ts";

it("talks to the real Bot API: one fenced thread, and a long turn that failed is not reported as done", async () => {
  const folder = mkdtempSync(join(tmpdir(), "slack-api-"));
  const tasks: any[] = [], messages: any[] = [], posted: string[] = [], modes: unknown[] = [];
  let busy = false, turn = 0;
  const store = {
    bot: (id: string) => (id === "b1" ? { id, name: "Scout" } : undefined),
    taskByThread: (_bot: string, thread: string) => tasks.find((task) => task.threadId === thread),
    createTask: (...args: unknown[]) => { modes.push(args[5]); const task = { threadId: `t${tasks.length + 1}` }; tasks.push(task); return task; },
    patchTask: (_bot: string, thread: string, patch: object) => Object.assign(tasks.find((task) => task.threadId === thread), patch),
    appendMessage: (thread: string, line: object) => { const row = { ...line, thread, id: `m${messages.length}`, at: Date.now() }; messages.push(row); return row; },
    messagesFor: (thread: string) => messages.filter((line) => line.thread === thread),
    onChange: () => () => {},
  };
  const startTurn = async (_bot: string, _text: string, opts: BotApiTurnOptions) => {
    if (++turn === 1) {
      setTimeout(() => { store.appendMessage(opts.threadId, { role: "bot", kind: "text", text: "Hola" }); opts.onSettled({ ok: true, text: "Hola" }); }, 10);
      return;
    }
    busy = true;
    setTimeout(() => { busy = false; opts.onSettled({ ok: false, text: "engine stopped" }); }, 400);
  };
  const manager = new BotApiManager({ file: join(folder, "api.json") });
  const { key } = manager.enable("b1");
  const host = createBotApiHost({ store, manager, startTurn, threadBusy: () => busy, canStart: () => true, canConfine: () => true, hooksBaseUrl: () => "http://x", manageRefusal: () => null, waitMs: 100 } as unknown as BotApiHostDeps);
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://x");
    if (url.pathname.startsWith("/hooks/")) return void host.door(req, res, url);
    let raw = "";
    for await (const chunk of req) raw += chunk;
    posted.push(JSON.parse(raw).text);
    res.end('{"ok":true}');
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const bridge = new SlackBridge({ appToken: "xapp-1", botToken: "xoxb-1", botKey: key, users: ["U1"], botUrl: `${base}/hooks/api/bots/b1/messages`, stateFile: join(folder, "threads.json"), slackApi: `${base}/api` }, { log: () => {}, readEveryMs: 50 });
    for (const text of ["uno", "dos"]) await bridge.handle({ payload: { event: { type: "app_mention", user: "U1", channel: "C1", ts: text, thread_ts: "1", text } } });
    expect(posted).toEqual(["Hola", expect.stringContaining("no written answer")]);
    expect(tasks).toEqual([expect.objectContaining({ botApi: true, outside: true })]);
    expect(modes).toEqual(["ask"]);
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(folder, { recursive: true, force: true });
  }
});
