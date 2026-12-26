// A person's own server with their computer lent to it: the words are said here, the real desktop code carries them out there.
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { validSharedOperation } from "../../electron/computer-sharing.mjs";
import { executeSharedOperation } from "../../electron/shared-computer-access.mjs";
import { launchVerificationServer } from "../../scripts/control-omb.ts";
import { hostTimeout } from "../testing/host-timeout.ts";

it.skipIf(process.platform === "win32")("answers a quick command about the lent computer with no AI, even for a bot whose AI is gone, and only with Full access", async () => {
  const fixture = await launchVerificationServer();
  const { url, dataDir } = fixture.info;
  const dump = join(dataDir, "fake-claude-dump.json");
  const computer = { id: randomUUID(), secret: randomBytes(32).toString("hex") };
  const jobs: string[] = [];
  let lending = true;
  let token = "";
  const api = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const response = await fetch(url + path, {
      method, headers: { "content-type": "application/json", origin: url, ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const value = await response.json() as any;
    expect(response.ok, `${method} ${path}: ${JSON.stringify(value)}`).toBe(true);
    return value;
  };
  let desktop: Promise<void> | undefined;
  try {
    const { code } = await api("POST", "/api/auth/pairing", { label: "Mac", scopes: ["admin", "client"] });
    token = (await api("POST", "/api/auth/pair", { code })).token;
    expect((await api("GET", "/api/auth/session")).lending).toMatchObject({ quickCommands: true });
    const { environmentId } = await api("GET", "/.well-known/unelora/environment");
    const secret = { "x-omb-computer-secret": computer.secret };
    await api("POST", "/api/shared-computers/connect", {
      id: computer.id, name: "MAC", environmentId, folders: [], terminal: false, computer: true, platform: process.platform, quickCommands: true,
    }, secret);
    desktop = (async () => {
      while (lending) {
        const { job } = await api("POST", `/api/shared-computers/${computer.id}/poll`, {}, secret).catch(() => ({ job: null }));
        if (!job) continue;
        expect(validSharedOperation(job.operation, computer.id)).toBe(true);
        jobs.push(job.operation.arguments.kind);
        await api("POST", `/api/shared-computers/${computer.id}/lease`, { jobId: job.id }, secret);
        const result = await executeSharedOperation({ enabled: true, computer: true, terminal: false, folders: [] }, job.operation, new AbortController().signal);
        await api("POST", `/api/shared-computers/${computer.id}/result`, { jobId: job.id, result }, secret);
      }
    })();
    const { bot } = await api("POST", "/api/bots", { name: "Ayudante" });
    const ask = async (text: string, to = bot) => {
      await api("POST", `/api/bots/${to.id}/messages`, { threadId: to.threadId, text });
      let replies: any[] = [];
      await expect.poll(async () => {
        const { messages } = await api("GET", `/api/threads/${to.threadId}/messages?limit=100`);
        replies = messages.slice(messages.findLastIndex((line: any) => line.role === "user" && line.text === text) + 1);
        return replies.some((line) => line.turnSucceeded !== undefined);
      }, { timeout: hostTimeout(30_000) }).toBe(true);
      return replies.map((line) => line.text ?? "").join("\n");
    };
    await api("PATCH", `/api/bots/${bot.id}`, { approvalMode: "full" });
    expect(await ask("¿Cómo está mi computadora?")).toMatch(/Disco: quedan .+ GB de .+ GB/);
    expect(jobs).toEqual(["health"]);
    expect(existsSync(dump)).toBe(false);

    const orphan = (await api("POST", "/api/bots", { name: "Sin IA", modelSelection: { instanceId: "gone", model: "gone" } })).bot;
    expect(orphan.modelSelection.instanceId).toBe("gone");
    await api("PATCH", `/api/bots/${orphan.id}`, { approvalMode: "full" });
    expect(await ask("¿Cómo está mi computadora?", orphan)).toMatch(/Disco: quedan .+ GB de .+ GB/);
    expect(jobs.splice(1)).toEqual(["health"]);
    const refused = await fetch(`${url}/api/bots/${orphan.id}/messages`, {
      method: "POST", headers: { "content-type": "application/json", origin: url, authorization: `Bearer ${token}` }, body: JSON.stringify({ threadId: orphan.threadId, text: "Resume la historia de Cuba" }),
    });
    expect(refused.status).toBe(409);

    await api("PATCH", `/api/bots/${bot.id}`, { approvalMode: "ask" });
    await ask("Dime, ¿cómo está mi computadora?");
    await ask("Silencia la computadora");
    expect(jobs).toEqual(["health"]);
    expect(existsSync(dump)).toBe(true);
  } finally {
    lending = false;
    await fixture.close();
    await desktop;
  }
}, hostTimeout(90_000));
