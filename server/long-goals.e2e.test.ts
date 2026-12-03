// A bot keeps a goal through the real internal route, the server restarts, and at its time the bot takes a turn in the
// same conversation with nobody writing. Another bot's turn cannot touch it. It proves timing, place and provenance.
import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

import { launchVerificationServer, runControlOmb, verificationServerEnvironment } from "../scripts/control-omb.ts";
import { removeTempDir, waitForExit } from "./testing/cleanup.ts";

/** A zone whose clock reads midday now, so the wake falls inside the person's day whenever this runs. */
function middayZone(): string {
  const away = 12 - new Date().getUTCHours();
  return away === 0 ? "UTC" : `Etc/GMT${away > 0 ? "-" : "+"}${Math.abs(away)}`;
}

it("wakes the bot for its goal after a restart, with nobody writing, and the person can pause and remove it", async () => {
  const folder = mkdtempSync(join(tmpdir(), "omb-long-goals-"));
  const gate = join(folder, "finish");
  const zone = middayZone();
  const env = { FAKE_CLAUDE_MODE: "slow", FAKE_CLAUDE_SLOW_FINISH_GATE: gate, FAKE_CLAUDE_VERSION: "2.0.76", TZ: zone };
  const fixture = await launchVerificationServer(env);
  let server: ChildProcess | undefined;
  const { url, dataDir, logPath } = fixture.info;
  const api = async (method: string, path: string, body?: unknown, expected = 200, token?: string) => {
    const response = await fetch(url + path, {
      method, headers: { "content-type": "application/json", origin: url, ...(token ? { authorization: `Bearer ${token}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const result = await response.json() as any;
    expect(response.status, `${method} ${path}: ${JSON.stringify(result)}`).toBe(expected);
    return result;
  };
  const dump = () => JSON.parse(readFileSync(fixture.fixtureDumpPath, "utf8"));
  const turnPrompt = (): string => { try { return JSON.stringify(dump().prompt); } catch { return ""; } };
  const turnToken = async (after = "") => {
    let token = "";
    await expect.poll(() => {
      try { token = dump().mcpConfig.mcpServers.agents.env.OMB_COMMS_TOKEN; } catch { return false; }
      return Boolean(token) && token !== after;
    }, { timeout: 20_000 }).toBe(true);
    return token;
  };
  try {
    const bot = (await api("POST", "/api/bots", { name: "Scout" }, 201)).bot;
    const other = (await api("POST", "/api/bots", { name: "Mira" }, 201)).bot;
    const goals = async () => (await api("GET", `/api/bots/${bot.id}/goals`)).goals;
    await runControlOmb(["send", "--bot", bot.id, "--task", bot.threadId, "--text", "I want ten orders a day", "--url", url]);
    const token = await turnToken();
    await api("POST", "/api/internal/long-goals", { title: "Ten orders a day", outcome: "Ten a day for a week" }, 201, token);
    await api("POST", "/api/internal/long-goals", { title: "x", outcome: "y", extra: 1 }, 400, token);
    const [goal] = await goals();
    expect(goal).toMatchObject({ title: "Ten orders a day", status: "active", progress: 0, threadId: bot.threadId });
    expect(goal).not.toHaveProperty("origin");

    await runControlOmb(["send", "--bot", other.id, "--task", other.threadId, "--text", "hello", "--url", url]);
    const theirs = await turnToken(token);
    await api("POST", "/api/internal/long-goals", { id: goal.id, status: "dropped" }, 404, theirs);
    await api("POST", "/api/internal/long-goals", { id: goal.id, progress: 10, note: "Looked at last week", nextStep: "Pick five products" }, 200, token);
    await api("POST", "/api/internal/long-goals", { id: goal.id, everyHours: 1, level: "ask" }, 200, token);
    await api("POST", "/api/internal/long-goals", { id: goal.id, level: "allowed" }, 403, token);
    expect((await goals())[0]).toMatchObject({ everyHours: 1, level: "ask" });
    await api("POST", "/api/internal/long-goals", { id: goal.id, try: "Photo first; compare orders in 7 days" }, 200, token);
    await api("POST", "/api/internal/long-goals", { id: goal.id, status: "done" }, 409, token);
    await api("POST", "/api/internal/long-goals", { title: "Faster site", outcome: "Under 2 s", propose: true }, 201, token);
    expect((await goals()).find((one: any) => one.title === "Faster site")).toMatchObject({ status: "proposed" });
    await api("DELETE", `/api/long-goals/${(await goals()).find((one: any) => one.title === "Faster site").id}`);
    writeFileSync(gate, "finish");
    await expect.poll(async () => (await api("GET", "/api/bots?messages=0")).bots.some((one: any) => one.busy), { timeout: 20_000 }).toBe(false);

    await waitForExit(fixture.child, { signal: "SIGTERM" });
    const path = join(dataDir, "long-goals.json");
    const file = JSON.parse(readFileSync(path, "utf8"));
    file.goals[0].nextAt = Date.now() - 60_000;
    writeFileSync(path, JSON.stringify(file));
    const log = openSync(logPath, "a", 0o600);
    server = spawn(process.execPath, ["--experimental-strip-types", fileURLToPath(new URL("./index.ts", import.meta.url))], {
      cwd: fileURLToPath(new URL("..", import.meta.url)), stdio: ["ignore", log, log],
      env: { ...verificationServerEnvironment(env, dataDir, Number(new URL(url).port)), TZ: zone },
    });
    closeSync(log);
    await expect.poll(async () => { try { return (await fetch(`${url}/api/health`)).ok; } catch { return false; } }, { timeout: 30_000 }).toBe(true);

    await expect.poll(turnPrompt, { timeout: 60_000, interval: 500 }).toContain("[Goal: it is time");
    expect(turnPrompt()).toContain("Pick five products");
    expect(turnPrompt()).toContain("Photo first; compare orders in 7 days");
    expect(turnPrompt()).toContain("Do not send, publish, pay, buy");
    const rows = (await api("GET", `/api/threads/${bot.threadId}/messages?limit=100`)).messages;
    expect(rows.filter((row: any) => row.role === "user").map((row: any) => row.text)).toEqual(["I want ten orders a day"]);
    expect((await goals())[0].nextAt).toBeGreaterThan(Date.now());

    expect((await api("PATCH", `/api/long-goals/${goal.id}`, { status: "paused" })).goal).toMatchObject({ status: "paused" });
    expect((await goals())[0].nextAt).toBeUndefined();
    await api("PATCH", `/api/long-goals/${goal.id}`, { status: "asking" }, 400);
    await api("PATCH", `/api/long-goals/${goal.id}`, {}, 400);
    expect((await api("PATCH", `/api/long-goals/${goal.id}`, { level: "allowed", everyHours: 24 })).goal).toMatchObject({ level: "allowed", everyHours: 24 });
    await api("DELETE", `/api/long-goals/${goal.id}`);
    expect(await goals()).toEqual([]);
  } finally {
    await waitForExit(server, { signal: "SIGTERM" });
    await fixture.close();
    await removeTempDir(folder);
  }
}, 180_000);
