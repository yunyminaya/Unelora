import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { createLongGoals, insideDay, LONG_GOALS_FILE, wireGoal, type LongGoalRecord } from "./long-goals.ts";

const HOUR = 60 * 60_000;
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "omb-long-goals-"));
  dirs.push(dir);
  const state = { now: Date.UTC(2026, 11, 3, 12), busy: false, wrote: 0, alive: true, fail: false, answers: true as boolean | null };
  const started: Array<{ id: string; prompt: string }> = [];
  const make = () => createLongGoals({
    dataDir: dir, now: () => state.now, alive: () => state.alive, busy: () => state.busy, wroteAt: () => state.wrote, zone: () => "UTC", probe: async () => state.answers, log: () => {},
    start: async (goal: LongGoalRecord, prompt) => { if (state.fail) throw new Error("paused"); started.push({ id: goal.id, prompt }); },
  });
  let goals = make();
  const create = (over: Record<string, unknown> = {}) => goals.create({ botId: "b", threadId: "t", title: "Sell 10 a day", outcome: "10 orders a day for a week", origin: { kind: "user", request: "sell more" }, ...over });
  const made = (over: Record<string, unknown> = {}) => {
    const result = create(over);
    if (!result.ok) throw new Error(result.error);
    return result.goal;
  };
  return { state, started, create, made, dir, get goals() { return goals; }, restart: () => { goals = make(); } };
}

describe("long goals", () => {
  it("wakes the bot at its time, once, and keeps the goal across a restart", async () => {
    const s = setup();
    const goal = s.made({ everyHours: 5 });
    await s.goals.tick();
    expect(s.started).toEqual([]);
    s.restart();
    s.state.now = goal.nextAt!;
    expect(s.goals.selfStarted("b", "t")).toBe(false);
    await s.goals.tick();
    await s.goals.tick();
    expect([s.goals.selfStarted("b", "t"), s.goals.selfStarted("b", "other")]).toEqual([true, false]);
    s.restart();
    expect(s.goals.selfStarted("b", "t")).toBe(true);
    s.state.wrote = s.state.now + 1;
    expect(s.goals.selfStarted("b", "t")).toBe(false);
    expect(s.started.map((one) => one.id)).toEqual([goal.id]);
    expect(s.started[0]!.prompt).toContain("Do not send, publish, pay, buy");
    if (process.platform !== "win32") expect(statSync(join(s.dir, LONG_GOALS_FILE)).mode & 0o777).toBe(0o600);
  });

  it("never wakes at night in the person's zone", async () => {
    expect(insideDay(Date.UTC(2026, 11, 3, 23), "UTC")).toBe(Date.UTC(2026, 11, 4, 8));
    expect(insideDay(Date.UTC(2026, 11, 3, 23), "America/New_York")).toBe(Date.UTC(2026, 11, 3, 23));
    expect(insideDay(Date.UTC(2026, 11, 3, 2, 10), "Asia/Kolkata")).toBe(Date.UTC(2026, 11, 3, 2, 30));
    const s = setup();
    s.made();
    s.state.now = Date.UTC(2026, 11, 5, 3);
    await s.goals.tick();
    expect(s.started).toEqual([]);
    expect(s.goals.nextDueAt()).toBe(Date.UTC(2026, 11, 5, 8));
  });

  it("wakes at any hour when a watched site stops answering, once, and records when it answers again", async () => {
    const s = setup();
    expect(s.create({ watch: "http://shop.example" })).toMatchObject({ ok: false });
    s.made({ watch: "https://shop.example" });
    s.state.now = Date.UTC(2026, 11, 3, 23);
    const look = async (answers: boolean | null) => { s.state.answers = answers; s.state.now += 6 * 60_000; await s.goals.tick(); };
    await look(true);
    await look(false);
    await look(null);
    expect(s.started).toEqual([]);
    await look(false);
    expect(s.started).toHaveLength(1);
    expect(s.started[0]!.prompt).toContain("https://shop.example/: not answering since");
    await look(false);
    expect(s.started).toHaveLength(1);
    await look(true);
    expect(s.goals.list("b")[0]!.history.map((one) => one.kind)).toEqual(["created", "down", "up"]);
    expect(wireGoal(s.goals.list("b")[0]!).watch).toEqual({ url: "https://shop.example/" });
  });

  it("asks with options, sleeps until the person writes, then goes on", async () => {
    const s = setup();
    const goal = s.made();
    s.goals.update("b", goal.id, { ask: "Which product?", options: ["A", "B", "", "C", "D", "E"] });
    expect(s.goals.get(goal.id)).toMatchObject({ status: "asking", question: { text: "Which product?", options: ["A", "B", "C", "D"] } });
    s.state.now += 72 * HOUR;
    await s.goals.tick();
    expect(s.started).toEqual([]);
    s.state.wrote = s.state.now;
    await s.goals.tick();
    expect(s.goals.get(goal.id)).toMatchObject({ status: "active" });
    expect(s.goals.get(goal.id)!.question).toBeUndefined();
  });

  it("stops by itself after three wakes that moved nothing, and an update starts the count again", async () => {
    const s = setup();
    const goal = s.made({ everyHours: 24 });
    const day = async () => { s.state.now = s.goals.get(goal.id)!.nextAt!; await s.goals.tick(); };
    await day(); await day();
    s.goals.update("b", goal.id, { progress: 20, note: "Listed five products" });
    await day(); await day(); await day(); await day();
    expect(s.started).toHaveLength(5);
    expect(s.goals.get(goal.id)).toMatchObject({ status: "stalled", progress: 20 });
    expect(s.goals.nextDueAt()).toBeNull();
  });

  it("waits for a busy chat and tries a refused start again without using up a wake", async () => {
    const s = setup();
    const goal = s.made();
    s.state.now = goal.nextAt!;
    s.state.busy = true;
    await s.goals.tick();
    expect(s.started).toEqual([]);
    s.state.busy = false;
    s.state.fail = true;
    s.state.now = s.goals.get(goal.id)!.nextAt!;
    await s.goals.tick();
    expect(s.goals.get(goal.id)).toMatchObject({ status: "active", idleWakes: 0, nextAt: s.state.now + HOUR });
  });

  it("paused, done and dropped goals never wake; only done reads 100%", async () => {
    const s = setup();
    const [a, b, c] = [s.made({ title: "A" }), s.made({ title: "B" }), s.made({ title: "C" })];
    s.goals.update("b", a.id, { status: "paused" });
    s.goals.update("b", b.id, { status: "done" });
    s.goals.update("b", c.id, { progress: 100, note: "almost" });
    s.goals.update("b", c.id, { status: "dropped" });
    s.state.now = Date.UTC(2026, 11, 20, 12);
    await s.goals.tick();
    expect(s.started).toEqual([]);
    expect([a, b, c].map((goal) => s.goals.get(goal.id)!.progress)).toEqual([0, 100, 99]);
    expect(s.goals.update("b", b.id, { progress: 1 })).toMatchObject({ ok: false });
    expect(s.goals.update("b", c.id, { status: "active" })).toMatchObject({ ok: true, goal: { status: "active" } });
    expect(s.goals.update("b", a.id, { status: "active" })).toMatchObject({ ok: true, goal: { status: "active" } });
  });

  it("keeps one level of sub-goals, refuses a repeat, and never touches another bot's goal", () => {
    const s = setup();
    const parent = s.made({ category: "money" });
    const child = s.made({ title: "Better photos", parentId: parent.id });
    expect(child).toMatchObject({ parentId: parent.id, category: "money" });
    expect(s.create({ title: "Deeper", parentId: child.id })).toMatchObject({ ok: false });
    expect(s.create({ title: "sell 10 A DAY" })).toMatchObject({ ok: false });
    expect(s.goals.update("other", parent.id, { status: "dropped" })).toMatchObject({ ok: false });
    s.goals.remove(parent.id);
    expect(s.goals.list("b")).toEqual([]);
  });

  it("caps open goals, drops those of a gone chat, and starts empty from a broken file", async () => {
    const s = setup();
    for (let i = 0; i < 20; i += 1) s.made({ title: `Goal ${i}` });
    expect(s.create({ title: "One more" })).toMatchObject({ ok: false });
    s.state.alive = false;
    await s.goals.tick();
    s.state.alive = true;
    expect(s.goals.list("b")).toEqual([]);
    writeFileSync(join(s.dir, LONG_GOALS_FILE), "{");
    s.restart();
    expect(s.goals.list("b")).toEqual([]);
  });

  it("the wire form leaves out where the request came from", () => {
    const goal = setup().made();
    expect(wireGoal(goal)).not.toHaveProperty("origin");
    expect(wireGoal(goal)).not.toHaveProperty("idleWakes");
  });
});
