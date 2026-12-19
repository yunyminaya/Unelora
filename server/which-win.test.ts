import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const stat = vi.hoisted(() => ({ calls: 0 }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, statSync: ((...args: Parameters<typeof fs.statSync>) => { stat.calls += 1; return fs.statSync(...args); }) as typeof fs.statSync };
});
const { whichWin } = await import("./env-path.ts");

let root = "";
const PATHEXT = ".COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH;.MSC";
const env = (...dirs: string[]) => ({ PATH: dirs.join(delimiter), PATHEXT });
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "which-win-")); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("finds a program in the order Windows would, and only a file", () => {
  const [first, second] = [join(root, "a"), join(root, "b")];
  for (const dir of [first, second]) mkdirSync(dir);
  mkdirSync(join(first, "claude.EXE"));
  writeFileSync(join(first, "claude"), "");
  writeFileSync(join(second, "claude.EXE"), "");
  writeFileSync(join(second, "claude.CMD"), "");
  expect(whichWin("claude", env(join(root, "missing"), second, first))).toBe(join(second, "claude.EXE"));
  expect(whichWin("claude", env(first, second))).toBe(join(first, "claude"));
  expect(whichWin("codex", env(first, second))).toBeNull();
});

it("sees a program installed or removed after the folder was read", async () => {
  expect(whichWin("codex", env(root))).toBeNull();
  await new Promise((resolve) => setTimeout(resolve, 20));
  const program = join(root, "codex.CMD");
  writeFileSync(program, "");
  expect(whichWin("codex", env(root))).toBe(program);
  await new Promise((resolve) => setTimeout(resolve, 20));
  rmSync(program);
  expect(whichWin("codex", env(root))).toBeNull();
});

it("asks the disk once for each folder, however many endings a program may have", () => {
  const dirs = Array.from({ length: 40 }, (_, at) => join(root, String(at)));
  for (const dir of dirs) mkdirSync(dir);
  whichWin("first", env(...dirs));
  stat.calls = 0;
  for (const name of ["claude", "codex", "gemini"]) whichWin(name, env(...dirs));
  expect(stat.calls).toBe(3 * dirs.length);
});
