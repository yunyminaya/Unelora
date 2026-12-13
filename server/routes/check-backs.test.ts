import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { createCheckBacks } from "../host/check-backs.ts";
import { createFollowUpBudget, FOLLOW_UP_MESSAGES, type FollowUpLineage } from "../host/follow-up-budget.ts";
import type { RequestAuth } from "../request-auth.ts";
import { CHECK_BACK_MESSAGES, checkBackLineage, checkBackRefusal, createCheckBackRoutes, createCheckBackToolRoutes, type CheckBackTurnFacts } from "./check-backs.ts";
import { PASS, type RouteContext } from "./table.ts";

const T0 = Date.UTC(2026, 10, 19, 14, 0);
const auth = { kind: "loopback", scopes: ["admin", "client"] } as RequestAuth;
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function ctx(path: string, method: string, body?: unknown) {
  const sent: { status?: number; body?: Record<string, unknown> } = {};
  const context = { req: {} as RouteContext["req"], res: {} as RouteContext["res"], url: new URL(`http://x${path}`), path, method, auth,
    json: ((_res: unknown, status: number, value: Record<string, unknown>) => { sent.status = status; sent.body = value; }) as unknown as RouteContext["json"],
    readBody: (async () => body) as unknown as RouteContext["readBody"] } as RouteContext;
  return { context, sent };
}

function setup(refusal: string | null = null, ownerLine?: string, lineage: FollowUpLineage | null = null) {
  const dir = mkdtempSync(join(tmpdir(), "omb-check-back-routes-"));
  dirs.push(dir);
  const checkBacks = createCheckBacks({ dataDir: dir, now: () => T0, alive: () => true, busy: () => false, line: (record) => `line-${record.id}`, start: async () => {}, log: () => {} });
  const budget = createFollowUpBudget({ dataDir: dir, now: () => T0 });
  let body: unknown;
  const tool = createCheckBackToolRoutes({
    checkBacks, requireActive: () => {}, botId: () => "scout", threadId: () => "t1", refusal: () => refusal, zone: () => "America/New_York",
    origin: () => ({ kind: "user", request: "watch CI" }), ownerLine: () => ownerLine, readBody: async () => body, now: () => T0,
    followUps: { lineage: () => lineage, budget },
  });
  const call = async (args: unknown) => {
    body = args;
    const { context, sent } = ctx("/api/internal/check-backs", "POST", args);
    await tool(context);
    return sent;
  };
  return { checkBacks, budget, call };
}

const person: CheckBackTurnFacts = { owned: true, room: false, depth: 0, handedOff: false, routineRun: false, outsideDriven: false, personStarted: true, guest: false };

describe("checkBackRefusal", () => {
  it("lets the person's own turn in a one-to-one chat set one", () => {
    expect(checkBackRefusal(person)).toBeNull();
  });

  it("refuses rooms, guests, handed-on work, routines and outside events with a line for the bot", () => {
    expect(checkBackRefusal({ ...person, owned: false })).toBe(CHECK_BACK_MESSAGES.notYours);
    expect(checkBackRefusal({ ...person, room: true })).toBe(CHECK_BACK_MESSAGES.room);
    expect(checkBackRefusal({ ...person, guest: true })).toBe(CHECK_BACK_MESSAGES.guest);
    for (const facts of [{ depth: 1 }, { handedOff: true }, { routineRun: true }, { outsideDriven: true }, { personStarted: false }]) {
      expect(checkBackRefusal({ ...person, ...facts })).toBe(CHECK_BACK_MESSAGES.notPerson);
    }
  });
});

describe("check-backs a routine run or handed-on work sets", () => {
  const routine = { lineage: { run: "routine:run-1", level: 0 }, carried: false };
  const handed = { lineage: { run: "handoff:root", level: 0 }, carried: false };

  it("lets a scheduled routine's run and work handed on for the person or their routine set one, counted against that run", () => {
    expect(checkBackRefusal({ ...person, routineRun: true, personStarted: false, followUp: routine })).toBeNull();
    expect(checkBackLineage({ ...person, routineRun: true, personStarted: false, followUp: routine })).toEqual(routine.lineage);
    expect(checkBackRefusal({ ...person, depth: 1, handedOff: true, followUp: handed })).toBeNull();
    expect(checkBackLineage({ ...person, depth: 1, handedOff: true, followUp: handed })).toEqual(handed.lineage);
  });

  it("still refuses an outside event, a room, a guest and a turn with no such run", () => {
    const run = { ...person, routineRun: true, personStarted: false };
    expect(checkBackRefusal({ ...run, followUp: null })).toBe(CHECK_BACK_MESSAGES.notPerson);
    expect(checkBackRefusal({ ...run, outsideDriven: true, followUp: routine })).toBe(CHECK_BACK_MESSAGES.notPerson);
    expect(checkBackRefusal({ ...run, room: true, followUp: routine })).toBe(CHECK_BACK_MESSAGES.room);
    expect(checkBackRefusal({ ...run, guest: true, followUp: routine })).toBe(CHECK_BACK_MESSAGES.guest);
    expect(checkBackRefusal({ ...run, owned: false, followUp: routine })).toBe(CHECK_BACK_MESSAGES.notYours);
  });

  it("leaves the person's own turn uncounted, but counts a follow-up's own turn whatever origin it kept", () => {
    expect(checkBackLineage({ ...person, followUp: routine })).toBeNull();
    const carried = { lineage: { run: "handoff:root", level: 1 }, carried: true };
    expect(checkBackRefusal({ ...person, followUp: carried })).toBeNull();
    expect(checkBackLineage({ ...person, followUp: carried })).toEqual(carried.lineage);
  });

  it("records the follow-up one level deeper, within 24 hours and three per run, and never past one more level", async () => {
    const { checkBacks, call } = setup(null, undefined, { run: "routine:run-1", level: 0 });
    expect(await call({ when: "in 25 hours", note: "x" })).toMatchObject({ status: 409, body: { error: FOLLOW_UP_MESSAGES.far } });
    for (const note of ["one", "two", "three"]) expect((await call({ when: "in 2 hours", note })).status).toBe(201);
    expect(checkBacks.list("scout", "t1").map((record) => record.followUp)).toEqual(Array(3).fill({ run: "routine:run-1", level: 1 }));
    expect(await call({ when: "in 2 hours", note: "four" })).toMatchObject({ status: 409, body: { error: FOLLOW_UP_MESSAGES.spent } });
    const deep = setup(null, undefined, { run: "routine:run-2", level: 2 });
    expect(await deep.call({ when: "in 2 hours", note: "x" })).toMatchObject({ status: 409, body: { error: FOLLOW_UP_MESSAGES.deep } });
    const person = setup();
    expect((await person.call({ when: "in 30 hours", note: "x" })).status).toBe(201);
    expect(person.checkBacks.list("scout", "t1")[0]!.followUp).toBeUndefined();
  });

  it("never cancels one, its own or the person's", async () => {
    const { checkBacks, call } = setup(null, undefined, { run: "routine:run-1", level: 0 });
    await call({ when: "in 2 hours", note: "x" });
    expect(await call({ cancel: "all" })).toMatchObject({ status: 403, body: { error: CHECK_BACK_MESSAGES.followUpCancel } });
    expect(checkBacks.list("scout", "t1")).toHaveLength(1);
    expect((await call({})).status).toBe(200);
  });

  it("does not count one that was not stored", async () => {
    const { budget, call } = setup(null, undefined, { run: "routine:run-1", level: 0 });
    expect((await call({ when: "in 30 seconds", note: "x" })).status).toBe(409);
    expect(budget.refusal({ run: "routine:run-1", level: 0 }, 60_000)).toBeNull();
    for (let one = 0; one < 3; one++) expect((await call({ when: "in 2 hours", note: `n${one}` })).status).toBe(201);
  });
});

describe("check_back tool route", () => {
  it("passes other paths", async () => {
    const { checkBacks } = setup();
    const tool = createCheckBackToolRoutes({ checkBacks, requireActive: () => {}, botId: () => "b", threadId: () => "t", refusal: () => null, zone: () => "UTC", origin: () => ({ kind: "outside" }), readBody: async () => ({}) });
    expect(await tool(ctx("/api/internal/waits", "POST").context)).toBe(PASS);
  });

  it("sets one in the person's zone, applies at once with nobody asked, lists and cancels it", async () => {
    const { checkBacks, call } = setup();
    const made = await call({ when: "Friday 9am", note: "chase the client", if: "they haven't replied" });
    expect(made.status).toBe(201);
    expect(String(made.body?.text)).toContain("Fri 20 Nov 09:00 (America/New_York; 2026-11-20T14:00:00.000Z)");
    const [record] = checkBacks.list("scout", "t1");
    expect(record).toMatchObject({ note: "chase the client", condition: "they haven't replied", dueAt: Date.UTC(2026, 10, 20, 14, 0), origin: { kind: "user", request: "watch CI" } });
    const listed = await call({});
    expect(String(listed.body?.text)).toContain(record!.id);
    const cancelled = await call({ cancel: record!.id });
    expect(cancelled.status).toBe(200);
    expect(checkBacks.list("scout", "t1")).toEqual([]);
    expect((await call({ cancel: "nope" })).status).toBe(404);
  });

  it("cancels them all", async () => {
    const { checkBacks, call } = setup();
    await call({ when: "in 10 minutes", note: "one" });
    await call({ when: "in 20 minutes", note: "two" });
    expect((await call({ cancel: "all" })).body?.text).toContain("Cancelled 2 check-backs");
    expect(checkBacks.list("scout", "t1")).toEqual([]);
  });

  it("refuses with a short line to the bot, never an ask", async () => {
    const { call } = setup();
    expect(await call({ when: "in 30 seconds", note: "x" })).toMatchObject({ status: 409, body: { error: expect.stringContaining("less than a minute") } });
    expect(await call({ when: "in 100 days", note: "x" })).toMatchObject({ status: 409, body: { error: expect.stringContaining("90 days") } });
    expect(await call({ when: "someday", note: "x" })).toMatchObject({ status: 400, body: { error: expect.stringContaining("when:") } });
    expect(await call({ when: "in 1 hour" })).toMatchObject({ status: 400 });
    expect(await call({ when: "in 1 hour", note: "x", extra: 1 })).toMatchObject({ status: 400 });
    const refused = setup(CHECK_BACK_MESSAGES.room);
    expect(await refused.call({ when: "in 1 hour", note: "x" })).toMatchObject({ status: 403, body: { error: CHECK_BACK_MESSAGES.room } });
  });
});

describe("the line's Cancel", () => {
  it("cancels for someone who may act in that chat, and 404s for anyone who can't see it", async () => {
    const { checkBacks, call } = setup();
    await call({ when: "in 1 hour", note: "x" });
    const [record] = checkBacks.list("scout", "t1");
    const hidden = createCheckBackRoutes({ checkBacks, sees: () => false, refusal: () => null });
    const blocked = createCheckBackRoutes({ checkBacks, sees: () => true, refusal: () => "Only the person who started this conversation or sent this request, or a workspace admin, can answer this card." });
    const allowed = createCheckBackRoutes({ checkBacks, sees: () => true, refusal: () => null });
    const path = `/api/check-backs/${record!.id}/cancel`;
    const a = ctx(path, "POST"); await hidden(a.context); expect(a.sent.status).toBe(404);
    const b = ctx(path, "POST"); await blocked(b.context); expect(b.sent.status).toBe(403);
    expect(checkBacks.list("scout", "t1")).toHaveLength(1);
    const c = ctx(path, "POST"); await allowed(c.context); expect(c.sent.status).toBe(200);
    expect(checkBacks.list("scout", "t1")).toEqual([]);
    const d = ctx(path, "POST"); await allowed(d.context); expect(d.sent.status).toBe(404);
  });
});

describe("check_back and the lent computer", () => {
  it("records the owner's line only when the setting turn could use the lent computer", async () => {
    const lent = setup(null, "u1");
    expect((await lent.call({ when: "in 10 minutes", note: "look at the build" })).status).toBe(201);
    expect(lent.checkBacks.list("scout", "t1")[0]!.ownerLine).toBe("u1");
    const plain = setup();
    await plain.call({ when: "in 10 minutes", note: "look at the build" });
    expect(plain.checkBacks.list("scout", "t1")[0]!.ownerLine).toBeUndefined();
  });
});
