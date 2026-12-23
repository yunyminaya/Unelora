// Taking back a change to a skill a bot wrote: Undo from its card, or an earlier version from its history.
import { skillVersions, type SkillVersion } from "./skill-history.ts";
import { LEARN_SOURCE_PREFIX } from "./skill-learn.ts";
import {
  applyStagedSkillWrite, installedLearnedSkillMatches, readManifest, readSkillReferences, rejectStagedSkillWrite, removeSkill, skillStateDir, stageSkillWrite,
  type SkillListing, type StagedSkillAction,
} from "./skills.ts";

function replaceSkillWith(botId: string, name: string, version: { skillMd: string; source: string; references?: Array<{ path: string; content: string }> }): SkillListing | { error: string } {
  const staged = stageSkillWrite(botId, {
    action: "update",
    targetName: name,
    files: [{ path: "SKILL.md", content: version.skillMd }, ...(version.references ?? [])],
    source: version.source,
    keepReferences: false,
  });
  if ("error" in staged) return staged;
  const applied = applyStagedSkillWrite(botId, staged.id, {
    expectedSha256: staged.sha256,
    expectedReferencesSha256: staged.referencesSha256 ?? null,
  });
  if ("error" in applied) rejectStagedSkillWrite(botId, staged.id);
  return applied;
}

/** The versions a skill had before, newest first; none for a skill the bot did not write or one all bots share. */
export function earlierSkillVersions(botId: string, name: string): SkillVersion[] {
  if (!Object.hasOwn(readManifest(botId), name)) return [];
  const entry = readManifest(botId)[name];
  return entry?.source.startsWith(LEARN_SOURCE_PREFIX) && !entry.allBots ? skillVersions(skillStateDir(botId), name) : [];
}

/** Puts an earlier version back; the one it replaces joins the history, so this can be taken back too. */
export function restoreSkillVersion(botId: string, name: string, versionId: string): SkillListing | { error: string } {
  const version = earlierSkillVersions(botId, name).find((one) => one.id === versionId);
  return version ? replaceSkillWith(botId, name, version) : { error: "That earlier version is no longer kept." };
}

const LISTED_VERSIONS = 3;

/** The bot's skills with the ids and dates of their latest earlier versions, never their text. */
export function withEarlierVersions<T extends { name: string }>(botId: string, skills: readonly T[]): Array<T & { earlier?: Array<{ id: string; savedAt: number }> }> {
  return skills.map((skill) => {
    const earlier = earlierSkillVersions(botId, skill.name).slice(0, LISTED_VERSIONS).map(({ id, savedAt }) => ({ id, savedAt }));
    return earlier.length ? { ...skill, earlier } : skill;
  });
}

/** skill_manage "restore" as the update it amounts to, so it gets the same card, scan and Undo as any other change. */
export function restoredSkillRequest<T extends Record<string, unknown>>(botId: string, body: T): T | { restoreError: string } {
  if (body.action !== "restore") return body;
  const name = typeof body.skill_name === "string" ? body.skill_name.trim() : "";
  const wanted = typeof body.base_revision === "string" ? body.base_revision.trim() : "";
  const versions = earlierSkillVersions(botId, name);
  const version = wanted ? versions.find((one) => one.id === wanted) : versions[0];
  if (!version) {
    return { restoreError: versions.length
      ? `"${name}" has no earlier version ${wanted}: copy the id from skills_list.`
      : `No earlier version of "${name}" is kept. Only a skill you wrote and later changed has one.` };
  }
  const kept = new Set(version.references?.map((file) => file.path));
  const removed = (readSkillReferences(botId, name) ?? []).filter((file) => !kept.has(file.path)).map((file) => ({ path: file.path, content: "" }));
  return {
    ...body, action: "update", skill_name: name, skill_md: version.skillMd, base_revision: undefined,
    source: version.source.slice(LEARN_SOURCE_PREFIX.length) || "conversation",
    references: [...(version.references ?? []), ...removed],
  };
}

export function undoSkillWrite(
  botId: string,
  write: {
    stagedId: string;
    name: string;
    action: StagedSkillAction;
    previous?: { skillMd: string; source: string; references?: Array<{ path: string; content: string }> };
  },
): { undone: true } | { stale: true } | { error: string } {
  const entry = readManifest(botId)[write.name];
  if (!entry || entry.appliedStageId !== write.stagedId || !installedLearnedSkillMatches(botId, write.name, entry)) {
    return { stale: true };
  }
  if (write.action === "create") {
    const removed = removeSkill(botId, write.name);
    return "error" in removed ? removed : { undone: true };
  }
  if (!write.previous) return { error: "This change can't be undone here." };
  const restored = replaceSkillWith(botId, write.name, write.previous);
  return "error" in restored ? restored : { undone: true };
}
