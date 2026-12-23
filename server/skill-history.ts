// The earlier versions of a skill a bot wrote, so a change that made it worse can be taken back at any time.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";

import { writeFileAtomic } from "./atomic.ts";

export const MAX_SKILL_VERSIONS = 10;

const versionSchema = z.object({
  id: z.string().regex(/^[a-f0-9]{16}$/),
  savedAt: z.number().int().nonnegative(),
  source: z.string(),
  skillMd: z.string(),
  references: z.array(z.object({ path: z.string(), content: z.string() })).optional(),
});
const historySchema = z.object({ version: z.literal(1), versions: z.array(versionSchema) });
export type SkillVersion = z.infer<typeof versionSchema>;

const historyPath = (stateDir: string, name: string): string => join(stateDir, "history", `${name}.json`);

/** Newest first. */
export function skillVersions(stateDir: string, name: string): SkillVersion[] {
  let text: string;
  try {
    text = readFileSync(historyPath(stateDir, name), "utf8");
  } catch {
    return [];
  }
  try {
    return historySchema.parse(JSON.parse(text)).versions;
  } catch {
    console.warn(`skills: the history of ${name} is unreadable`);
    return [];
  }
}

export function keepSkillVersion(stateDir: string, name: string, replaced: Omit<SkillVersion, "id" | "savedAt">, now = Date.now()): void {
  const id = createHash("sha256").update(JSON.stringify([replaced.skillMd, replaced.references ?? []])).digest("hex").slice(0, 16);
  const versions = [{ id, savedAt: now, ...replaced }, ...skillVersions(stateDir, name).filter((version) => version.id !== id)].slice(0, MAX_SKILL_VERSIONS);
  const path = historyPath(stateDir, name);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileAtomic(path, `${JSON.stringify({ version: 1, versions })}\n`, { mode: 0o600 });
}

/** The update is already in place, so a history that cannot be written only loses this one version. */
export function keepReplacedSkill(stateDir: string, name: string, replaced: { skillMd: string | null; references: SkillVersion["references"] | null; source: string }): void {
  if (replaced.skillMd === null || !replaced.references) return;
  try {
    keepSkillVersion(stateDir, name, { skillMd: replaced.skillMd, source: replaced.source, ...(replaced.references.length ? { references: replaced.references } : {}) });
  } catch (error) {
    console.warn(`skills: could not keep the earlier version of ${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export const forgetSkillVersions = (stateDir: string, name: string): void => rmSync(historyPath(stateDir, name), { force: true });
