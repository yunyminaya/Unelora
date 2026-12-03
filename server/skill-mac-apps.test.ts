import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

import { loadBundledSkills } from "./skill-library.ts";

const script = join(process.cwd(), "skills", "mac-apps", "mac-apps.js");

it("loads both guides, and every action the Mac one names exists", () => {
  const skills = loadBundledSkills(join(process.cwd(), "skills"));
  expect(skills.map((one) => one.manifest.id)).toEqual(expect.arrayContaining(["mac-apps", "import-memory"]));
  const named = [...skills.find((one) => one.manifest.id === "mac-apps")!.instructions.matchAll(/^\| `([a-z-]+)` \|/gmu)].map((match) => match[1]);
  expect(named).toEqual(["calendar-list", "calendar-add", "reminders-list", "reminder-add", "contacts-find", "message-send"]);
});

it.runIf(process.platform === "darwin")("compiles, and refuses an unknown action or a bad date before it opens any app", () => {
  const dir = mkdtempSync(join(tmpdir(), "omb-mac-apps-"));
  try { execFileSync("osacompile", ["-l", "JavaScript", "-o", join(dir, "a.scpt"), script]); } finally { rmSync(dir, { recursive: true, force: true }); }
  const run = (...args: string[]) => spawnSync("osascript", ["-l", "JavaScript", script, ...args], { encoding: "utf8" }).stderr;
  expect(run("erase", "{}")).toContain("Unknown action");
  expect(run("constructor", "{}")).toContain("Unknown action");
  expect(run("calendar-add", '{"title":"x","start":"soon"}')).toContain("start must be a date");
});
