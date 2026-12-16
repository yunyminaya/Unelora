// Real server and real Chrome, the repository's fake engine: a browser request is learned once, then repeated before the AI.
import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { launchVerificationServer, verificationServerEnvironment } from "../../scripts/control-omb.ts";
import { CHROME } from "../browser/cdp/testing/real-chrome.ts";
import { waitForExit } from "../testing/cleanup.ts";
import { hostTimeout } from "../testing/host-timeout.ts";

const REQUEST = "Busca lamparas en la tienda";

it.skipIf(!CHROME)("learns a browser request, repeats it with one AI start, and leaves it to the AI once the page changed or the switch is off", async () => {
  let price = "19 €";
  let field = "Buscar";
  const shop = createServer((req, res) => {
    const query = new URL(req.url!, "http://shop").searchParams.get("q");
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<!doctype html><title>Tienda</title>${query === null
      ? `<form><input type="search" name="q" aria-label="${field}"></form>` : `<h1>${query}</h1><p>Cuesta ${price}</p>`}`);
  });
  await new Promise<void>((resolve) => shop.listen(0, "127.0.0.1", resolve));
  const address = `http://127.0.0.1:${(shop.address() as AddressInfo).port}/`;
  const fixture = await launchVerificationServer();
  const { dataDir, url, logPath } = fixture.info;
  const calls = join(dataDir, "calls.json");
  const prompts = join(dataDir, "prompts.jsonl");
  const browser = (name: string, input: Record<string, unknown> = {}) => ({ server: "browser", name: `agent_browser_${name}`, input });
  const script = (...next: unknown[]) => writeFileSync(calls, JSON.stringify(next));
  const prompted = () => (existsSync(prompts) ? readFileSync(prompts, "utf8").trim().split("\n").filter(Boolean) : []);
  let server: ChildProcess | undefined;
  const api = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(url + path, {
      method, headers: { "content-type": "application/json", origin: url },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(30_000),
    });
    const value = await response.json() as any;
    expect(response.ok, `${method} ${path}: ${JSON.stringify(value)}`).toBe(true);
    return value;
  };
  try {
    await waitForExit(fixture.child, { signal: "SIGTERM" });
    const configPath = join(dataDir, "config.json");
    const config = JSON.parse(readFileSync(configPath, "utf8"));
    config.features = { ...config.features, browser: true };
    config.browserEngine = { engine: "chrome", egress: { localNetwork: true, allow: [`127.0.0.1:${new URL(address).port}`] } };
    writeFileSync(configPath, JSON.stringify(config));
    const log = openSync(logPath, "a", 0o600);
    server = spawn(process.execPath, ["--experimental-strip-types", fileURLToPath(new URL("../index.ts", import.meta.url))], {
      cwd: fileURLToPath(new URL("../..", import.meta.url)),
      env: {
        ...verificationServerEnvironment({}, dataDir, Number(new URL(url).port)), AGENT_BROWSER_EXECUTABLE_PATH: CHROME!,
        FAKE_CLAUDE_TOOL_CALLS_FILE: calls, FAKE_CLAUDE_PROMPTS: prompts,
      },
      stdio: ["ignore", log, log],
    });
    closeSync(log);
    await expect.poll(async () => {
      try { return (await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(1_000) })).ok; } catch { return false; }
    }, { timeout: 30_000 }).toBe(true);

    const { bot } = await api("POST", "/api/bots", { name: "Comprador" });
    await api("PATCH", `/api/bots/${bot.id}`, { approvalMode: "full" });
    const { threadId } = bot;
    const ask = async () => {
      const before = prompted().length;
      const sent = Date.now();
      await api("POST", `/api/bots/${bot.id}/messages`, { threadId, text: REQUEST });
      let fresh: any[] = [];
      await expect.poll(async () => {
        const { messages } = await api("GET", `/api/threads/${threadId}/messages?limit=100`);
        fresh = messages.slice(messages.findLastIndex((line: any) => line.role === "user" && line.text === REQUEST) + 1);
        return fresh.some((line) => line.turnSucceeded !== undefined) && !(await api("GET", "/api/bots")).bots.find((row: any) => row.id === bot.id).busy;
      }, { timeout: hostTimeout(90_000), interval: 250 }).toBe(true);
      expect(Date.now()).toBeGreaterThan(sent);
      const marked = fresh.find((line) => line.savedSteps)?.savedSteps;
      return { prompts: prompted().slice(before), marked, rows: fresh.flatMap((line) => (line.tool ? [`${line.tool.name} ${line.tool.ok}`] : [])) };
    };

    script(browser("open", { url: address }), browser("fill", { ref: "e1", text: "lamparas", submit: true }), browser("read"));
    const first = await ask();
    expect(first.marked, JSON.stringify(first)).toMatchObject({ learned: true, browser: true });

    price = "25 €";
    script();
    const second = await ask();
    expect(second.prompts).toHaveLength(1);
    expect(second.prompts[0]).toContain("Cuesta 25 €");
    expect(second.rows).toEqual(["mcp__browser__agent_browser_open true", "mcp__browser__agent_browser_fill true"]);
    expect(second.marked).toEqual({ recipeId: first.marked.recipeId, replayed: true, browser: true });

    await api("PATCH", "/api/config", { features: { savedSteps: false } });
    const off = await ask();
    expect(off.prompts).toHaveLength(1);
    expect(off.prompts[0]).not.toContain("Cuesta");
    expect(off.marked).toBeUndefined();
    await api("PATCH", "/api/config", { features: { savedSteps: true } });

    field = "Correo";
    const changed = await ask();
    expect(changed.prompts).toHaveLength(1);
    expect(changed.prompts[0]).toContain("1 of 2 ran, then one failed");
    expect(changed.marked).toBeUndefined();
    const after = await ask();
    expect(after.rows).toEqual([]);
  } catch (error) {
    throw new Error(`${String(error)}\n${readFileSync(logPath, "utf8").slice(-3_000)}`, { cause: error });
  } finally {
    if (server) await waitForExit(server, { signal: "SIGTERM" });
    shop.close();
    await fixture.close();
  }
}, hostTimeout(240_000));
