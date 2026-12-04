import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

import { launchVerificationServer, runControlOmb } from "../scripts/control-omb.ts";
import { request } from "../scripts/mcp-server.ts";
import type { WireMessage } from "../shared/wire.ts";

const UNFINISHED = "Encontré el producto, pero la ficha dio error. Todavía no he terminado el video.";

async function oneRequest(replies: string[]) {
  const fixture = await launchVerificationServer({ ...process.env, FAKE_CLAUDE_REPLIES: JSON.stringify(replies), FAKE_CLAUDE_TOOL_CALLS: "[]" });
  try {
    const control = async (...args: string[]) => runControlOmb([...args, "--url", fixture.info.url]) as Promise<any>;
    const bot = (await control("new-bot", "--name", "Keep going probe")).bot;
    const thread: string = bot.activeTaskId;
    await control("send", "--bot", bot.id, "--task", thread, "--text", "haz el video de la licuadora");
    expect((await control("wait", "--bot", bot.id, "--task", thread, "--timeout", "60")).status).toBe("settled");
    const messages = (await request(`/api/threads/${thread}/messages?limit=200`, {}, fixture.info.url) as { messages: WireMessage[] }).messages;
    const lastPrompt = String(JSON.parse(readFileSync(fixture.fixtureDumpPath, "utf8")).prompt.message.content);
    const asked = messages.findIndex((m) => m.role === "user");
    return { said: messages.slice(asked + 1).filter((m) => m.role === "bot" && m.kind === "text").map((m) => m.text), lastPrompt };
  } finally { await fixture.close(); }
}

it("sends a bot that stopped with the work unfinished back to it, in the same request", async () => {
  const { said, lastPrompt } = await oneRequest([UNFINISHED, "Ya está listo el video."]);
  expect(said).toEqual([UNFINISHED, "Ya está listo el video."]);
  expect(lastPrompt).toContain("ended the turn with the work unfinished");
}, 120_000);

it("never sends a bot that keeps saying it is unfinished back more than three times", async () => {
  const { said } = await oneRequest([UNFINISHED, UNFINISHED, UNFINISHED, UNFINISHED, UNFINISHED, "never reached"]);
  expect(said.length).toBeGreaterThanOrEqual(2);
  expect(said.length).toBeLessThanOrEqual(4);
  expect(said).not.toContain("never reached");
}, 180_000);
