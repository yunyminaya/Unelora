import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { ConnectedReads } from "../connected-reads.ts";
import type { Routine, RoutineRun } from "../routines.ts";
import type { PageResult } from "../wait-probes.ts";
import { pageChange, readWatchedPage, samePage } from "./page-watch.ts";
import { CHECKS_FILE, createRoutineChecks } from "./routine-checks.ts";

const MINUTE = 60_000;
const URL_A = "https://shop.test/lamp";
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe("comparing a page's words", () => {
  it("ignores clock times and ages, and nothing else", () => {
    expect(samePage("Lamp $20 updated 10:41 AM", "Lamp $20 updated 11:02 PM")).toBe(true);
    expect(samePage("Lamp $20, 5 minutes ago", "Lamp $20, an hour ago")).toBe(true);
    expect(samePage("Lámpara, hace 5 minutos", "Lámpara, hace una hora")).toBe(true);
    expect(samePage("Lamp $20", "Lamp $25")).toBe(false);
  });

  it("shows every changed part, however far apart, and leaves the rest out", () => {
    const middle = Array.from({ length: 5_000 }, (_, at) => `word${at}`).join(" ");
    const change = pageChange(URL_A, `Sale on hats today ${middle} the lamp costs $20 with shipping included`, `Sale on boots today ${middle} the lamp costs $25 with shipping included`);
    expect(change.before).toContain("hats");
    expect(change.before).toContain("$20");
    expect(change.after).toContain("boots");
    expect(change.after).toContain("$25");
    expect(change.after).not.toContain("word2500");
    expect(change.after.length).toBeLessThan(800);
  });

  it("shows words that were only added or only removed", () => {
    expect(pageChange(URL_A, "one two three four five six", "one two three four five six Sold out").after).toContain("Sold out");
    expect(pageChange(URL_A, "one two three four five six Sold out", "one two three four five six").before).toContain("Sold out");
  });
});

it("never reads an address on this computer or a private network", async () => {
  for (const url of ["http://127.0.0.1:1/", "http://192.168.1.1/", "http://169.254.169.254/latest/meta-data", "http://[::1]/"]) {
    expect(await readWatchedPage(url)).toMatchObject({ ok: false, refused: true });
  }
});

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "unelora-page-watch-"));
  dirs.push(dir);
  let now = Date.parse("2026-12-23T08:00:00Z");
  const web: Record<string, PageResult> = { [URL_A]: { ok: true, text: "The lamp costs $20 today" } };
  const fetched: string[] = [];
  const runs: RoutineRun[] = [];
  const reads: ConnectedReads = { connected: async () => { throw new Error("not for a page"); }, session: () => ({}) as never };
  const create = () => createRoutineChecks({
    dataDir: dir, reads, now: () => now, mayRead: () => true, fenced: () => true, timeZone: () => "UTC", runs: () => runs, dismissedFrom: () => [], report: () => {},
    readPage: async (url) => { fetched.push(url); return web[url] ?? { ok: false, refused: false, error: "The page could not be reached." }; },
  });
  const routine = (extra: Partial<Routine> = {}): Routine => ({
    id: "watch", name: "Lamp", prompt: "Tell me when the price drops.", target: "bot", botId: "bot", runOn: "vela", enabled: true,
    schedule: { type: "interval", everyMinutes: 15, anchorAt: 0 }, durationMinutes: 30, nextRunAt: null, createdAt: 0, updatedAt: 0, checks: ["web"], pages: [URL_A], ...extra,
  });
  return { create, routine, web, fetched, runs, advance: (ms: number) => { now += ms; }, stored: () => JSON.parse(readFileSync(join(dir, CHECKS_FILE), "utf8")).routines.watch };
}

const run = (key: string, status: RoutineRun["status"]): RoutineRun => ({
  id: key, routineId: "watch", routineName: "Lamp", target: "bot", botId: "bot", runOn: "vela", scheduledFor: 0, status, manual: false, checkKey: key, createdAt: 0,
});

describe("a routine that watches a page", () => {
  it("starts no run for the first read or an unchanged page, and one for a change", async () => {
    const h = setup();
    const checks = h.create();
    expect(await checks.check(h.routine(), { manual: false })).toEqual({ read: ["web"] });
    expect(await checks.check(h.routine(), { manual: false })).toEqual({ read: ["web"] });
    h.web[URL_A] = { ok: true, text: "The lamp costs $15 today" };
    const { run: work } = await checks.check(h.routine(), { manual: false });
    expect(work!.prompt).toContain("Tell me when the price drops.");
    expect(work!.prompt).toMatch(/\[Records from a watched web page[\s\S]*\$20[\s\S]*\$15[\s\S]*\[end of records\]/);
    checks.settled(run(work!.key, "completed"));
    expect((await checks.check(h.routine(), { manual: false })).run).toBeUndefined();
  });

  it("keeps what it compares with across a restart", async () => {
    const h = setup();
    await h.create().check(h.routine(), { manual: false });
    h.web[URL_A] = { ok: true, text: "Sold out" };
    expect((await h.create().check(h.routine(), { manual: false })).run).toBeDefined();
  });

  it("hands a change out again when its run failed, and only once while it works", async () => {
    const h = setup();
    const checks = h.create();
    await checks.check(h.routine(), { manual: false });
    h.web[URL_A] = { ok: true, text: "Sold out" };
    const first = (await checks.check(h.routine(), { manual: false })).run!;
    h.runs.push(run(first.key, "running"));
    expect((await checks.check(h.routine(), { manual: false })).run).toBeUndefined();
    h.runs[0]!.status = "failed";
    checks.settled(h.runs[0]!);
    expect((await checks.check(h.routine(), { manual: false })).run).toBeDefined();
  });

  it("keeps a change found while no run may start", async () => {
    const h = setup();
    const checks = h.create();
    await checks.check(h.routine(), { manual: false });
    h.web[URL_A] = { ok: true, text: "Sold out" };
    expect((await checks.check(h.routine(), { manual: false, hold: "capped" })).run).toBeUndefined();
    expect((await checks.check(h.routine(), { manual: false })).run).toBeDefined();
  });

  it("says so when a page cannot be read, spaces out its tries, and never calls it a change", async () => {
    const h = setup();
    const checks = h.create();
    await checks.check(h.routine(), { manual: false });
    const good = h.web[URL_A]!;
    delete h.web[URL_A];
    const failed = await checks.check(h.routine(), { manual: false });
    expect(failed).toEqual({ trouble: "Couldn't read shop.test: The page could not be reached." });
    const tries = h.fetched.length;
    h.advance(MINUTE);
    expect((await checks.check(h.routine(), { manual: false })).trouble).toContain("shop.test");
    expect(h.fetched).toHaveLength(tries);
    h.web[URL_A] = good;
    h.advance(20 * MINUTE);
    expect(await checks.check(h.routine(), { manual: false })).toEqual({ read: ["web"] });
  });

  it("says when a page has no words without a browser", async () => {
    const h = setup();
    h.web[URL_A] = { ok: true, text: "" };
    expect((await h.create().check(h.routine(), { manual: false })).trouble).toContain("without a full browser");
  });

  it("forgets a page the routine no longer watches", async () => {
    const h = setup();
    const checks = h.create();
    await checks.check(h.routine(), { manual: false });
    h.web["https://other.test/"] = { ok: true, text: "Hi" };
    await checks.check(h.routine({ pages: ["https://other.test/"] }), { manual: false });
    expect(Object.keys(h.stored().pages)).toEqual(["https://other.test/"]);
  });
});
