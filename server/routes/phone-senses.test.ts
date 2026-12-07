import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createPhoneSenses } from "../phone-senses.ts";
import { requiredScope } from "../request-auth.ts";
import { createPhoneSensesRoutes, PHONE_SENSES_ROUTE } from "./phone-senses.ts";
import { PASS } from "./table.ts";

const NOW = Date.parse("2026-12-07T18:00:00Z");

function put(handler: ReturnType<typeof createPhoneSensesRoutes>, body: unknown, method = "PUT") {
  const sent: { status?: number; body?: unknown } = {};
  const res = { setHeader() {} } as never;
  return Promise.resolve(handler({
    req: { headers: { "content-type": "application/json" } } as never, res, path: PHONE_SENSES_ROUTE, method, auth: {} as never,
    json: (_res: unknown, status: number, payload: unknown) => { sent.status = status; sent.body = payload; },
    readBody: async () => body,
  } as never)).then(() => sent);
}

describe("phone senses", () => {
  it("keeps the latest reading, tells owner turns about it while fresh, and survives a restart", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "senses-"));
    let now = NOW;
    const senses = createPhoneSenses({ dataDir, now: () => now });
    const handler = createPhoneSensesRoutes(senses);
    expect(senses.prompt()).toBe("");
    const reading = { at: "2026-12-07T17:55:00Z", heart: { bpm: 72, at: "2026-12-07T17:54:00Z" }, stepsToday: 4_210, motion: "walking" };
    expect(await put(handler, reading)).toMatchObject({ status: 200 });
    expect(senses.prompt()).toContain("\"bpm\":72");
    expect(senses.prompt()).toContain("\"ageMinutes\":5");
    expect(createPhoneSenses({ dataDir, now: () => now }).prompt()).toContain("4210");
    now = NOW + 7 * 60 * 60_000;
    expect(senses.prompt()).toBe("");
    expect(await put(handler, {}, "DELETE")).toMatchObject({ status: 200 });
    expect(senses.latest()).toBeNull();
  });

  it("refuses readings that are not senses, and needs an owner device", async () => {
    const handler = createPhoneSensesRoutes(createPhoneSenses({ dataDir: mkdtempSync(join(tmpdir(), "senses-")) }));
    expect(await put(handler, { at: "2026-12-07T17:55:00Z", heart: { bpm: 900, at: "2026-12-07T17:55:00Z" } })).toMatchObject({ status: 400 });
    expect(await put(handler, { at: "2026-12-07T17:55:00Z", password: "x" })).toMatchObject({ status: 400 });
    expect(requiredScope("PUT", PHONE_SENSES_ROUTE)).toBe("admin");
    expect(await handler({ path: "/api/other" } as never)).toBe(PASS);
  });
});
