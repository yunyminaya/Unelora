import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { BotApiManager } from "./bot-api.ts";
import { checkRemote, encryptedAddress, RemoteTeammates } from "./remote-teammates.ts";
import { decodeCode, encodeCode, SERVER_LINK_PATH, ServerLinks } from "./server-links.ts";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

/** One server: its Bot API keys, its teammates elsewhere and its group links, all in its own folder. */
function server(base: string, coordinator = "coord", now = () => 1_000) {
  const dir = mkdtempSync(join(tmpdir(), "omb-server-links-"));
  dirs.push(dir);
  const keys = new BotApiManager({ file: join(dir, "bot-api.json"), now });
  const teammates = new RemoteTeammates({ file: join(dir, "remote-teammates.json"), now });
  const links = new ServerLinks({ teammates, keys, ownBase: () => base, coordinator: () => ({ id: coordinator, name: "Unelora" }), file: join(dir, "server-links.json"), now });
  return { dir, keys, teammates, links };
}

/** fetch that delivers a join's one call to the server it names, as its webhook receiver would. */
function wire(servers: Record<string, ReturnType<typeof server>>): typeof fetch {
  return (async (url: string, init: RequestInit) => {
    const target = Object.entries(servers).find(([base]) => url === `${base}${SERVER_LINK_PATH}`)?.[1];
    if (!target) throw new Error("no such server");
    try {
      return new Response(JSON.stringify(target.links.accept(JSON.parse(String(init.body)))), { status: 200 });
    } catch (error) {
      return new Response(JSON.stringify({ error: (error as Error).message }), { status: (error as { status?: number }).status ?? 500 });
    }
  }) as typeof fetch;
}

function joined(now = () => 1_000) {
  const pedro = server("https://pedro.example.com", "coord-pedro", now);
  const maria = server("http://maria.tailnet.ts.net:4000", "coord-maria", now);
  const fetch = wire({ "https://pedro.example.com": pedro, "http://maria.tailnet.ts.net:4000": maria });
  const withFetch = new ServerLinks({ teammates: maria.teammates, keys: maria.keys, ownBase: () => "http://maria.tailnet.ts.net:4000", coordinator: () => ({ id: "coord-maria", name: "Unelora" }), file: join(maria.dir, "server-links.json"), now, fetch });
  return { pedro, maria: { ...maria, links: withFetch } };
}

describe("joining two servers into a group", () => {
  it("links each coordinator to the other's with a key that only talks, both ways, from one code", async () => {
    const { pedro, maria } = joined();
    const { code } = pedro.links.invite({ group: "Mis compañías", name: "Tapicería Pedro" });
    expect(decodeCode(code)).toMatchObject({ base: "https://pedro.example.com", group: "Mis compañías", name: "Tapicería Pedro" });
    const link = await maria.links.join({ code, name: "Pescadería María" });
    expect(link).toMatchObject({ group: "Mis compañías", name: "Tapicería Pedro" });

    const atMaria = maria.teammates.list();
    const atPedro = pedro.teammates.list();
    expect(atMaria).toEqual([expect.objectContaining({ name: "Tapicería Pedro · Mis compañías", base: "https://pedro.example.com", botId: "coord-pedro", group: "Mis compañías" })]);
    expect(atPedro).toEqual([expect.objectContaining({ name: "Pescadería María · Mis compañías", base: "http://maria.tailnet.ts.net:4000", botId: "coord-maria", group: "Mis compañías" })]);
    // Each key works on the other's coordinator as a link key: not the bot's own key, and on no other bot.
    expect(pedro.keys.keyKind("coord-pedro", maria.teammates.get(atMaria[0]!.id)!.key)).toBe("link");
    expect(maria.keys.keyKind("coord-maria", pedro.teammates.get(atPedro[0]!.id)!.key)).toBe("link");
    expect(pedro.keys.keyKind("another-bot", maria.teammates.get(atMaria[0]!.id)!.key)).toBeNull();
    expect(pedro.keys.enabled("coord-pedro")).toBe(false);
    // The code is never kept, only its hash, and the keys only hashed on the side that checks them.
    expect(readFileSync(join(pedro.dir, "server-links.json"), "utf8")).not.toContain(decodeCode(code).token);
  });

  it("links a home server with no public address or open port, over its Tailscale name, and shows the phone only the other's host", async () => {
    const { pedro, maria } = joined();
    // María's server is at home: no https address of its own, only its tailnet name, which Tailscale reaches over its own outbound connection.
    const { code } = pedro.links.invite({ group: "Casa", name: "Tapicería Pedro" });
    await maria.links.join({ code, name: "Servidor de casa" });
    const seen = pedro.links.view();
    expect(seen.links).toEqual([expect.objectContaining({ group: "Casa", name: "Servidor de casa", host: "maria.tailnet.ts.net" })]);
    expect(JSON.stringify(seen)).not.toMatch(/bak_|"key"|"base"/);
    expect(maria.links.view().links).toEqual([expect.objectContaining({ host: "pedro.example.com" })]);
  });

  it("takes a code once, and not after 15 minutes", async () => {
    let now = 1_000;
    const { pedro, maria } = joined(() => now);
    const { code } = pedro.links.invite({ group: "G", name: "Pedro" });
    await maria.links.join({ code, name: "María" });
    await expect(maria.links.join({ code, name: "María" })).rejects.toThrow(/used, expired or never made here/);
    const late = pedro.links.invite({ group: "G", name: "Pedro" }).code;
    now += 15 * 60_000 + 1;
    await expect(maria.links.join({ code: late, name: "María" })).rejects.toThrow(/used, expired or never made here/);
    expect(maria.keys.keyKind("coord-maria", "bak_nothing-here-0000")).toBeNull();
  });

  it("refuses a group code made for another group, and a changed or cut code", async () => {
    const { pedro } = joined();
    const { code } = pedro.links.invite({ group: "G", name: "Pedro" });
    const { token } = decodeCode(code);
    expect(() => pedro.links.accept({ token, group: "Other", name: "X", base: "https://x.example.com", bot: "b", key: "bak_0123456789abcdef0123" })).toThrow(/another group/);
    expect(() => decodeCode(code.slice(0, -6))).toThrow(/cut or changed/);
    expect(() => decodeCode("hello")).toThrow(/unelora-group:/);
  });

  it("refuses anything not encrypted: a LAN server can't make a code, join with one or be named in one", async () => {
    const lan = server("http://192.168.1.20:4000");
    expect(() => lan.links.invite({ group: "G", name: "Casa" })).toThrow(/can't reach this one encrypted/);
    const { maria } = joined();
    await expect(maria.links.join({ code: encodeCode({ v: 1, base: "http://192.168.1.20:4000", group: "G", name: "Casa", token: "a".repeat(43) }), name: "María" })).rejects.toThrow(/isn't encrypted/);
    const { pedro } = joined();
    const { token } = decodeCode(pedro.links.invite({ group: "G", name: "Pedro" }).code);
    expect(() => pedro.links.accept({ token, group: "G", name: "Casa", base: "http://192.168.1.20:4000", bot: "b", key: "bak_0123456789abcdef0123" })).toThrow(/isn't encrypted/);
    expect(pedro.teammates.list()).toEqual([]);
  });

  it("removing a link ends its key and the teammate it made", async () => {
    const { pedro, maria } = joined();
    await maria.links.join({ code: pedro.links.invite({ group: "G", name: "Pedro" }).code, name: "María" });
    const key = maria.teammates.get(maria.teammates.list()[0]!.id)!.key;
    const [link] = pedro.links.list();
    expect(pedro.links.remove(link!.id)).toBe(true);
    expect(pedro.keys.keyKind("coord-pedro", key)).toBeNull();
    expect(pedro.teammates.list()).toEqual([]);
    expect(pedro.links.list()).toEqual([]);
  });
});

describe("only encrypted connections", () => {
  it("names what counts as encrypted", () => {
    for (const yes of ["https://a.example.com", "http://box.tail123.ts.net:4000", "http://127.0.0.1:4000", "http://localhost:4000"]) expect(encryptedAddress(yes), yes).toBe(true);
    for (const no of ["http://192.168.1.5:4000", "http://100.101.102.103:4000", "http://box.local:4000", "ftp://a.example.com"]) expect(encryptedAddress(no), no).toBe(false);
  });

  it("is on for a new install and off for one that already had teammates, until the owner says", () => {
    const fresh = server("https://a.example.com");
    expect(fresh.teammates.encryptedOnly()).toBe(true);
    expect(() => fresh.teammates.add({ name: "Casa", address: "http://192.168.1.5:4000/hooks/api/bots/b1/messages", key: "bak_0123456789abcdef0123" })).toThrow(/isn't encrypted/);

    const dir = mkdtempSync(join(tmpdir(), "omb-server-links-"));
    dirs.push(dir);
    writeFileSync(join(dir, "remote-teammates.json"), JSON.stringify({ version: 1, teammates: [] }));
    const older = new RemoteTeammates({ file: join(dir, "remote-teammates.json") });
    expect(older.encryptedOnly()).toBe(false);
    older.add({ name: "Casa", address: "http://192.168.1.5:4000/hooks/api/bots/b1/messages", key: "bak_0123456789abcdef0123" });
    older.setEncryptedOnly(true);
    expect(new RemoteTeammates({ file: join(dir, "remote-teammates.json") }).encryptedOnly()).toBe(true);
  });

  it("refuses a call to a saved plain-http teammate while it is on, without connecting", async () => {
    const dir = mkdtempSync(join(tmpdir(), "omb-server-links-"));
    dirs.push(dir);
    writeFileSync(join(dir, "remote-teammates.json"), JSON.stringify({ version: 1, teammates: [] }));
    const teammates = new RemoteTeammates({ file: join(dir, "remote-teammates.json") });
    const casa = teammates.add({ name: "Casa", address: "http://192.168.1.5:4000/hooks/api/bots/b1/messages", key: "bak_0123456789abcdef0123" });
    let calls = 0;
    const fetch = (async () => { calls++; return new Response("{}", { status: 404 }); }) as typeof globalThis.fetch;
    teammates.setEncryptedOnly(true);
    expect(await checkRemote(teammates.get(casa.id)!, { fetch })).toMatchObject({ ok: false, problem: "refused", detail: expect.stringContaining("isn't encrypted") });
    expect(calls).toBe(0);
  });
});
