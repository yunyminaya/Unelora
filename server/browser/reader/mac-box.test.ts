import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";

import { removeTempDir } from "../../testing/cleanup.ts";
import { macBoxArgs, macBoxAvailable, SANDBOX_EXEC } from "./mac-box.ts";

const dirs: string[] = [];
const scratch = (parent = tmpdir()) => { const dir = realpathSync(mkdtempSync(join(parent, "omb-mac-box-"))); dirs.push(dir); return dir; };
afterEach(async () => { for (const dir of dirs.splice(0)) await removeTempDir(dir); });

const inBox = (program: string, home: string, port: string, args: string[]) =>
  spawnSync(SANDBOX_EXEC, [...macBoxArgs(program, home, port), ...args], { encoding: "utf8", timeout: 20_000 });

it.skipIf(!macBoxAvailable())("reads its scratch folder and not the person's files", () => {
  const home = scratch();
  const own = scratch(homedir());
  writeFileSync(join(home, "page"), "page");
  writeFileSync(join(own, "private"), "private");
  expect(inBox("/bin/cat", home, "9", [join(home, "page")]).stdout).toBe("page");
  const refused = inBox("/bin/cat", home, "9", [join(own, "private")]);
  expect(refused.stdout).toBe("");
  expect(refused.stderr).toMatch(/not permitted/);
});

it.skipIf(!macBoxAvailable())("reaches the gate's port and no other", async () => {
  const servers = [createServer(), createServer()];
  await Promise.all(servers.map((server) => new Promise<void>((done) => { server.listen(0, "127.0.0.1", done); })));
  try {
    const [gate, other] = servers.map((server) => String((server.address() as { port: number }).port));
    const reaches = (port: string) => inBox("/usr/bin/nc", scratch(), gate!, ["-z", "-n", "127.0.0.1", port]).status;
    expect(reaches(gate!)).toBe(0);
    expect(reaches(other!)).not.toBe(0);
  } finally {
    await Promise.all(servers.map((server) => new Promise((done) => { server.close(done); })));
  }
});
