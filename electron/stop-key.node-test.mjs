import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createComputerSharing } from "./computer-sharing.mjs";
import { createStopKey } from "./stop-key.mjs";

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
const until = async (check, what) => { for (let i = 0; i < 400; i++) { if (check()) return; await settle(); } assert.fail(`never: ${what}`); };

function keyboard() {
  const helpers = [];
  const start = () => {
    const helper = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), killed: false, kill() { this.killed = true; } });
    helpers.push(helper);
    return helper;
  };
  const clock = { at: 0 };
  let stops = 0;
  const key = createStopKey({ binary: () => "/helper", start, now: () => clock.at, onStop: () => { stops++; } });
  const esc = async (at) => { clock.at = at; helpers.at(-1).stdout.write("esc\n"); await settle(); };
  return { key, helpers, esc, stops: () => stops };
}

test("Esc twice within a second stops; once, or slowly, does not", async () => {
  const k = keyboard();
  assert.equal(k.helpers.length, 0, "nothing listens before a bot acts");
  k.key.acting();
  k.key.acting();
  assert.equal(k.helpers.length, 1);
  await k.esc(0); await k.esc(1_500);
  assert.equal(k.stops(), 0);
  await k.esc(2_000);
  assert.equal(k.stops(), 1);
  await k.esc(2_200);
  assert.equal(k.stops(), 1, "a third press does not stop again");
  k.key.close();
  assert.ok(k.helpers[0].killed);
  k.key.acting();
  assert.equal(k.helpers.length, 1);
});

test("a helper that ends starts again with the next action", async () => {
  const k = keyboard();
  k.key.acting();
  k.helpers[0].emit("exit", 3);
  k.key.acting();
  assert.equal(k.helpers.length, 2);
  k.key.close();
});

test("where there is no helper, acting is unaffected", () => {
  createStopKey({ binary: () => null, onStop: () => assert.fail() }).acting();
  createStopKey({ binary: () => { throw new Error("no compiler"); }, onStop: () => assert.fail() }).acting();
});

test("the native helper listens until its owner goes away", { skip: process.platform !== "darwin" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "stop-key-"));
  try {
    const bin = join(dir, "helper");
    execFileSync("xcrun", ["swiftc", "-Onone", fileURLToPath(new URL("./resources/speech-helper.swift", import.meta.url)), "-o", bin], { timeout: 180_000 });
    const child = spawn(bin, ["--stop-key"], { stdio: ["pipe", "ignore", "ignore"] });
    const exit = once(child, "exit");
    child.stdin.end();
    const [code] = await exit;
    assert.ok(code === 0 || code === 3, `0 listened, 3 is macOS refusing to let it listen: ${code}`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("stopping ends the action under way and tells the server, which keeps its lending", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "stop-acting-"));
  const env = { id: "cloud-a", origin: "https://a.fixture.test", name: "A", cloud: { id: "c" } };
  const identity = { sessionId: randomUUID(), environmentId: randomUUID() };
  const told = [], results = [];
  let used = 0, id, polls = 0;
  const server = join(dir, "driver.mjs");
  writeFileSync(server, `process.stdin.on("data", (chunk) => { for (const line of chunk.toString().split("\\n").filter(Boolean)) { const m = JSON.parse(line); if (m.method === "initialize") console.log(JSON.stringify({ id: m.id, result: { serverInfo: { version: "0.63.3" } } })); } });`);
  const sharing = createComputerSharing({
    file: join(dir, "sharing.json"), environments: () => [env], enabled: async () => false, home: join(dir, "home"), screen: () => true,
    cloud: () => ({ status: "connected", accountId: "acct-a", origin: env.origin }), myCloud: () => env, ownClouds: () => [env],
    cuaConnection: () => ({ mcpCommand: process.execPath, mcpArgs: [server] }), onScreenUse: () => { used++; },
    hostControl: async () => ({ renew: async () => {}, release: async () => {} }),
    async fetch(url, { signal, body }) {
      const route = new URL(url).pathname;
      if (route === "/api/auth/session") return Response.json({ kind: "session", id: identity.sessionId, cloudHome: true, scopes: ["admin"] });
      if (route === "/.well-known/unelora/environment") return Response.json({ environmentId: identity.environmentId, capabilities: { sharedComputers: true } });
      if (route.endsWith("/connect")) id = JSON.parse(body).id;
      if (route.endsWith("/lease")) return Response.json({ active: true });
      if (route.endsWith("/stop")) told.push(route);
      if (route.endsWith("/result")) results.push(JSON.parse(body).result);
      if (route.endsWith("/poll")) {
        if (++polls === 1) return Response.json({ job: { id: randomUUID(), operation: { computer_id: id, action: "computer_call", tool_name: "click", arguments: { pid: 5, window_id: 6, x: 1, y: 1 } } } });
        await new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
      }
      return Response.json({ ok: true });
    },
  });
  t.after(() => { sharing.close(); rmSync(dir, { recursive: true, force: true }); });
  await sharing.stopActing();
  assert.deepEqual(told, [], "with no bot on the screen there is nothing to stop");
  await sharing.saveCloud(env, { folders: [], screen: true, internet: false });
  await until(() => used === 1, "the bot's click");
  await sharing.stopActing();
  await until(() => results.length === 1, "the click's answer");
  assert.equal(results[0].isError, true);
  assert.deepEqual(told, [`/api/shared-computers/${id}/stop`]);
  await until(() => polls > 1, "lending goes on");
});
