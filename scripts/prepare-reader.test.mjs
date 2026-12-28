import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { READER_ASSETS, READER_VERSION, readerTargets, stageReader, verifyReader } from "./prepare-reader.mjs";

const root = join(import.meta.dirname, "..");
const checkedIn = (name) => readFileSync(join(root, name), "utf8").replaceAll("\r\n", "\n");
const dirs = [];
const temp = () => { const dir = mkdtempSync(join(tmpdir(), "omb-prepare-reader-")); dirs.push(dir); return dir; };
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe("the packaged page reader", () => {
  it("is staged for every desktop package", () => {
    expect(readerTargets([], "darwin", "arm64")).toEqual(["darwin-arm64", "darwin-x64"]);
    expect(readerTargets(["--current"], "darwin", "arm64")).toEqual(["darwin-arm64"]);
    expect(readerTargets([], "win32", "x64")).toEqual(["win32-x64"]);
    expect(() => readerTargets([], "linux", "arm64")).toThrow(/no pinned build/);
    expect(() => readerTargets(["--all"])).toThrow(/Usage:/);
    const builder = checkedIn("electron-builder.yml");
    for (const target of ["darwin-${arch}", "win32-x64", "linux-x64"]) expect(builder).toContain(`from: dist-native/web-reader/${target}\n      to: web-reader`);
    expect(JSON.parse(checkedIn("package.json")).scripts["package:prepare"]).toContain("pnpm build:reader");
  });

  it("is the version and Linux build the server image carries", () => {
    const image = checkedIn("Dockerfile");
    expect(image).toContain(`OBSCURA_VERSION=${READER_VERSION}\n`);
    expect(image).toContain(READER_ASSETS["linux-x64"].sha256);
  });

  it("never carries the stealth build", () => {
    for (const { asset } of Object.values(READER_ASSETS)) expect(asset).toMatch(/-no-render\.(tar\.gz|zip)$/);
  });

  it("refuses changed, missing and extra files", () => {
    const dir = temp();
    expect(() => verifyReader(dir, "linux-x64")).toThrow(/Unexpected entries/);
    writeFileSync(join(dir, "obscura"), "changed");
    expect(() => verifyReader(dir, "linux-x64")).toThrow(/SHA-256/);
    writeFileSync(join(dir, "extra"), "");
    expect(() => verifyReader(dir, "linux-x64")).toThrow(/Unexpected entries/);
  });

  it("keeps the staged copy when the download is not the pinned one", async () => {
    const dir = temp();
    const staged = join(dir, "dist-native", "web-reader", "linux-x64");
    mkdirSync(staged, { recursive: true });
    writeFileSync(join(staged, "obscura"), "previous");
    const { fetch } = globalThis;
    globalThis.fetch = async () => new Response("not the release");
    try { await expect(stageReader(dir, "linux-x64")).rejects.toThrow(/SHA-256/); }
    finally { globalThis.fetch = fetch; }
    expect(readFileSync(join(staged, "obscura"), "utf8")).toBe("previous");
  });
});
