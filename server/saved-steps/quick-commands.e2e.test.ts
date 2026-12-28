// Real server, the repository's fake engine: a quick command is answered with no engine start, anything else reaches it.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer } from "../../scripts/control-omb.ts";
import { hostTimeout } from "../testing/host-timeout.ts";

it("answers the time with no AI, and sends the AI what is not a quick command", async () => {
  const fixture = await launchVerificationServer();
  const { url, dataDir } = fixture.info;
  const dump = join(dataDir, "fake-claude-dump.json");
  const api = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(url + path, {
      method, headers: { "content-type": "application/json", origin: url }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const value = await response.json() as any;
    expect(response.ok, `${method} ${path}: ${JSON.stringify(value)}`).toBe(true);
    return value;
  };
  try {
    const { bot } = await api("POST", "/api/bots", { name: "Reloj" });
    const ask = async (text: string) => {
      await api("POST", `/api/bots/${bot.id}/messages`, { threadId: bot.threadId, text });
      let replies: any[] = [];
      await expect.poll(async () => {
        const { messages } = await api("GET", `/api/threads/${bot.threadId}/messages?limit=100`);
        replies = messages.slice(messages.findLastIndex((line: any) => line.role === "user" && line.text === text) + 1);
        return replies.some((line) => line.turnSucceeded !== undefined);
      }, { timeout: hostTimeout(30_000) }).toBe(true);
      return replies.map((line) => line.text ?? "").join("\n");
    };
    expect(await ask("¿Qué hora es?")).toMatch(/(?:Es la|Son las) \d{1,2}:\d{2}/);
    expect(existsSync(dump)).toBe(false);
    await ask("¿Qué hora es en Madrid?");
    expect(readFileSync(dump, "utf8").length).toBeGreaterThan(0);
  } finally {
    await fixture.close();
  }
}, hostTimeout(90_000));
