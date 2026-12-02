import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { fetchLibraryTeam, parseTeamCatalog, TEAM_LIBRARY_RAW_ROOT } from "./team-library.ts";

const ROOT = join(import.meta.dirname, "..", "library");
const local = (async (url: string | URL | Request) => {
  const file = join(ROOT, String(url).slice(TEAM_LIBRARY_RAW_ROOT.length + 1));
  return existsSync(file) ? new Response(readFileSync(file, "utf8")) : new Response("", { status: 404 });
}) as typeof fetch;

describe("the library this repository publishes", () => {
  const catalog = parseTeamCatalog(JSON.parse(readFileSync(join(ROOT, "catalog.json"), "utf8")));

  it("is the folder the app reads", () => {
    expect(TEAM_LIBRARY_RAW_ROOT).toBe("https://raw.githubusercontent.com/yunyminaya/Unelora/main/library");
    expect(catalog.teams.length).toBeGreaterThan(0);
  });

  it.each(catalog.teams)("$slug opens with the members its card says", async (entry) => {
    expect(existsSync(join(ROOT, entry.readme))).toBe(true);
    const team = await fetchLibraryTeam(entry.slug, local);
    if (!("team" in team) || !team.team || !("members" in team.team)) throw new Error("not a team file");
    expect(team.team.members).toHaveLength(entry.members);
    expect(team.team.members.every((member) => member.soul)).toBe(true);
    expect(entry.avatars?.map((face) => face.name)).toEqual(team.team.members.map((member) => member.name));
  });
});
