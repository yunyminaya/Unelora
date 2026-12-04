import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

import { launchVerificationServer, runControlOmb } from "../scripts/control-omb.ts";
import { request } from "../scripts/mcp-server.ts";
import type { WireMessage } from "../shared/wire.ts";

const UNFINISHED = "Encontré el producto, pero la ficha dio error. Todavía no he terminado el video.";

async function oneRequest(replies: string[], env: NodeJS.ProcessEnv = { FAKE_CLAUDE_TOOL_CALLS: "[]" }) {
  const fixture = await launchVerificationServer({ ...process.env, FAKE_CLAUDE_REPLIES: JSON.stringify(replies), ...env });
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

it("sends a Codex bot on while its plan has a step left, and lets it end once the plan is done", async () => {
  const dir = mkdtempSync(join(tmpdir(), "omb-keep-going-"));
  const script = join(dir, "script.json");
  const plan = (status: string) => JSON.stringify([{ step: "buscar el video", status: "completed" }, { step: "editar en vertical", status }]);
  writeFileSync(script, JSON.stringify({ "haz el video": [{ plan: plan("inProgress") }, { say: "Ya tengo el video." }], "checklist still has steps": [{ plan: plan("completed") }, { say: "Ya está listo el video." }] }));
  const fixture = await launchVerificationServer({ ...process.env, FAKE_STREAM_SCRIPT: script, FAKE_STREAM_CADENCE: "200:0" }, undefined, undefined, undefined, undefined, undefined, ["codex"]);
  try {
    const control = async (...args: string[]) => runControlOmb([...args, "--url", fixture.info.url]) as Promise<any>;
    const bot = (await control("new-bot", "--name", "Plan probe")).bot;
    const thread: string = bot.activeTaskId;
    const api = (path: string, options: RequestInit = {}) => request(path, options, fixture.info.url);
    const codex = (await control("models")).instances.find((item: any) => item.instanceId === "codex");
    await api(`/api/bots/${bot.id}/tasks/${thread}`, { method: "PATCH", body: JSON.stringify({ modelSelection: { instanceId: "codex", model: codex.models.options[0].id }, requireAvailableModel: true }) });
    await control("send", "--bot", bot.id, "--task", thread, "--text", "haz el video de la licuadora");
    expect((await control("wait", "--bot", bot.id, "--task", thread, "--timeout", "60")).status).toBe("settled");
    const messages = (await api(`/api/threads/${thread}/messages?limit=200`) as { messages: WireMessage[] }).messages;
    const asked = messages.findIndex((m) => m.role === "user");
    expect(messages.slice(asked + 1).filter((m) => m.role === "bot" && m.kind === "text").map((m) => m.text)).toEqual(["Ya tengo el video.", "Ya está listo el video."]);
  } finally { await fixture.close(); rmSync(dir, { recursive: true, force: true }); }
}, 120_000);

it("sends a bot on while its checklist has a step left, and lets it end once the checklist is done", async () => {
  const dir = mkdtempSync(join(tmpdir(), "omb-keep-going-"));
  const calls = join(dir, "calls.json");
  const list = (status: string) => [{ name: "TodoWrite", input: { todos: [{ content: "buscar el video", status: "completed" }, { content: "editar en vertical", status }] } }];
  writeFileSync(calls, JSON.stringify({ "checklist still has steps": list("completed"), "haz el video": list("in_progress") }));
  try {
    const { said, lastPrompt } = await oneRequest(["Ya tengo el video.", "Ya está listo el video."], { FAKE_CLAUDE_TOOL_CALLS_FILE: calls });
    expect(said).toEqual(["Ya tengo el video.", "Ya está listo el video."]);
    expect(lastPrompt).toContain('"editar en vertical"');
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 120_000);

it("takes up a chat turn the AI service cut off, once, where it stopped", async () => {
  const dir = mkdtempSync(join(tmpdir(), "omb-keep-going-"));
  try {
    const { said, lastPrompt } = await oneRequest(["Ya está listo el video."], {
      FAKE_CLAUDE_TOOL_CALLS: "[]", FAKE_CLAUDE_TRANSIENTS: "4", FAKE_CLAUDE_STATE: join(dir, "launches"), FAKE_CLAUDE_RETRY_SCALE: "0.001",
    });
    expect(said).toContain("Ya está listo el video.");
    expect(lastPrompt).toContain("temporary failure of the AI service");
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 120_000);
