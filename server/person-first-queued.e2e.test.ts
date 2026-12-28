// Engines that take no message into a running turn (Copilot and Cline here; most engines are like them): what the person
// sends while the bot works is read and answered at once, in a turn of its own, with every message sent in a row.
import { randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

import { launchVerificationServer } from "../scripts/control-omb.ts";
import { removeTempDir } from "./testing/cleanup.ts";
import { hostTimeout } from "./testing/host-timeout.ts";

const JOB = "Write the whole yearly report";
const JOB_THINKING_MS = 60_000;
const FIRST = "Use euros in it";
const SECOND = "And how far along are you?";
const ANSWER = "Euros it is. I am halfway through.";

it.each([["copilot", "githubCopilot"], ["cline", "cline"]] as const)("answers what the person sends while %s works, without waiting for the work to end", async (engine, instanceId) => {
  const folder = mkdtempSync(join(tmpdir(), "omb-person-first-queued-"));
  const script = join(folder, "script.json");
  writeFileSync(script, JSON.stringify({
    [JOB]: [{ tool: "read figures" }, { say: "The figures are read. " }, { think: "x".repeat((JOB_THINKING_MS / 40) * 4) }, { say: "The report is done." }],
    [SECOND]: [{ say: ANSWER }],
  }));
  const owner = randomBytes(32).toString("base64url");
  const realFetch = globalThis.fetch;
  globalThis.fetch = (input, init = {}) => realFetch(input, { ...init,
    headers: { ...Object.fromEntries(new Headers(init.headers)), "x-unelora-desktop-owner": owner } });
  const fixture = await launchVerificationServer({ ...process.env, OMB_TEST_DESKTOP_OWNER_TOKEN: owner, FAKE_STREAM_SCRIPT: script },
    undefined, undefined, undefined, undefined, undefined, [engine]);
  try {
    const api = async (method: string, path: string, body?: unknown) => {
      const response = await fetch(fixture.info.url + path, { method, headers: { "content-type": "application/json", origin: fixture.info.url },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: response.status, body: await response.json() as any };
    };
    const instances = (await api("GET", "/api/instances")).body.instances as Array<{ instanceId: string; models?: { default?: string } }>;
    const model = instances.find((entry) => entry.instanceId === instanceId)?.models?.default ?? "";
    const created = await api("POST", "/api/bots", { name: "Writer", modelSelection: { instanceId, model } });
    expect(created.status).toBe(201);
    const bot = created.body.bot as { id: string; threadId: string };
    const transcript = async (): Promise<any[]> => (await api("GET", `/api/threads/${bot.threadId}/messages?limit=100`)).body.messages;
    const send = (text: string) => api("POST", `/api/bots/${bot.id}/messages`, { text, threadId: bot.threadId });

    expect((await send(JOB)).status).toBe(202);
    await expect.poll(async () => JSON.stringify(await transcript()).includes("read figures"), { timeout: hostTimeout(20_000) }).toBe(true);

    const sentAt = Date.now();
    for (const text of [FIRST, SECOND]) expect((await send(text)).body.queued).toBe(true);
    await expect.poll(async () => (await transcript()).some((message) => message.role === "bot" && message.kind === "text" && message.text === ANSWER),
      { timeout: hostTimeout(25_000) }).toBe(true);
    expect(Date.now() - sentAt).toBeLessThan(JOB_THINKING_MS / 2);

    const rows = await transcript();
    for (const text of [FIRST, SECOND]) expect(rows.filter((message) => message.role === "user" && message.text === text)).toHaveLength(1);
    expect(rows.map((message) => message.text).filter((text) => [FIRST, SECOND, ANSWER].includes(text))).toEqual([FIRST, SECOND, ANSWER]);
    expect(rows.filter((message) => message.tool?.name === "Paused its work to answer you first")).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain("your turn was paused for you to read it now");
    expect((await api("GET", "/api/bots?messages=0")).body.bots.find((entry: { id: string }) => entry.id === bot.id)?.queued ?? []).toEqual([]);
  } finally {
    globalThis.fetch = realFetch;
    await fixture.close();
    await removeTempDir(folder);
  }
}, hostTimeout(90_000));
