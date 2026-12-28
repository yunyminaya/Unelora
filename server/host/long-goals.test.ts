import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { createLongGoals, insideDay, LONG_GOAL_BUSY_MS, LONG_GOALS_FILE, wireGoal, type LongGoalRecord, LONG_GOAL_RETRY_HOURS } from "./long-goals.ts";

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

  it("holds its own work to the strictest level of the goals that woke it, until the person writes", async () => {
    const s = setup();
    const first = s.made({ everyHours: 0, level: "ask" });
    s.made({ title: "Other", everyHours: 1 });
    expect(first).toMatchObject({ everyHours: 1, level: "ask" });
    expect(s.goals.selfLevel("b", "t")).toBeNull();
    s.state.now += HOUR;
    await s.goals.tick();
    expect(s.started).toHaveLength(2);
    expect(s.started[0]!.prompt).toContain("ask before each send");
    expect(s.goals.selfLevel("b", "t")).toBe("ask");
    s.goals.update("b", first.id, { level: "prepare" });
    s.restart();
    expect(s.goals.selfLevel("b", "t")).toBe("prepare");
    s.goals.update("b", first.id, { status: "dropped" });
    expect(s.goals.selfLevel("b", "t")).toBe("prepare");
    s.state.wrote = s.state.now + 1;
    expect(s.goals.selfLevel("b", "t")).toBeNull();
  });

  it("keeps what it tries and learns, and brings the lessons to its next wakes in that conversation only", async () => {
    const s = setup();
    const goal = s.made(), beside = s.made({ title: "Beside" }), far = s.made({ title: "Far", threadId: "t2" });
    s.goals.update("b", goal.id, { trial: "Shorter titles; compare clicks after 7 days" });
    s.restart();
    s.state.now += 24 * HOUR;
    await s.goals.tick();
    const prompt = (id: string) => s.started.findLast((one) => one.id === id)!.prompt;
    expect(prompt(goal.id)).toContain("Shorter titles; compare clicks after 7 days");
    s.goals.update("b", goal.id, { learned: "Clicks went from 2% to 3%: keep short titles", status: "done" });
    expect(s.goals.get(goal.id)).toMatchObject({ status: "done", lessons: ["Clicks went from 2% to 3%: keep short titles"] });
    expect(s.goals.get(goal.id)!.trial).toBeUndefined();
    s.state.now += 24 * HOUR;
    await s.goals.tick();
    expect(prompt(beside.id)).toContain("keep short titles");
    expect(prompt(far.id)).not.toContain("keep short titles");
    for (let i = 0; i < 20; i += 1) s.goals.update("b", beside.id, { learned: `lesson ${i}` });
    expect(s.goals.get(beside.id)!.lessons).toHaveLength(12);
  });

  it("takes up again at once what a restart cut off, says so, and stops after three", async () => {
    const s = setup();
    const goal = s.made();
    s.state.now += 24 * HOUR;
    await s.goals.tick();
    s.restart();
    await s.goals.tick();
    expect(s.started).toHaveLength(2);
    expect([s.started[0]!.prompt.includes("A restart cut off"), s.started[1]!.prompt.includes("A restart cut off")]).toEqual([false, true]);
    s.restart();
    await s.goals.tick();
    s.restart();
    await s.goals.tick();
    expect(s.started).toHaveLength(3);
    expect(s.goals.get(goal.id)!.status).toBe("stalled");
  });

  it("does not repeat a run that ended before the restart, or that its bot reported on", async () => {
    const s = setup();
    const goal = s.made();
    s.state.now += 24 * HOUR;
    await s.goals.tick();
    s.state.now += LONG_GOAL_BUSY_MS;
    await s.goals.tick();
    s.restart();
    await s.goals.tick();
    expect(s.started).toHaveLength(1);
    s.state.now += 24 * HOUR;
    await s.goals.tick();
    s.goals.update("b", goal.id, { progress: 5 });
    s.restart();
    await s.goals.tick();
    expect(s.started).toHaveLength(2);
  });

  it("comes back from its copy when the file is damaged, and keeps the damaged one", () => {
    const s = setup();
    s.made();
    writeFileSync(join(s.dir, LONG_GOALS_FILE), "");
    s.restart();
    expect(s.goals.list("b")).toHaveLength(1);
    expect(readdirSync(s.dir).some((name) => name.includes("unreadable"))).toBe(true);
  });

  it("plans, checks itself, and comes back sooner when it chooses, at most eight times a day", async () => {
    const s = setup();
    s.state.now = Date.UTC(2026, 11, 3, 9);
    const goal = s.made({ plan: ["[x] Look at prices", "Write"] });
    expect(goal.plan).toEqual([{ text: "Look at prices", done: true }, { text: "Write", done: false }]);
    s.goals.update("b", goal.id, { againHours: 0, evidence: "3 orders in the panel" });
    for (let i = 0; i < 12; i += 1) {
      s.state.now += 15 * 60_000;
      await s.goals.tick();
      s.goals.update("b", goal.id, { againHours: 0, note: "more" });
    }
    expect(s.started).toHaveLength(8);
    expect(s.started[0]!.prompt).toContain("- [x] Look at prices");
    expect(s.goals.get(goal.id)!.nextAt).toBeGreaterThan(s.state.now + 12 * HOUR);
    expect(s.goals.get(goal.id)!.history.some((one) => one.kind === "checked")).toBe(true);
  });

  it("keeps a proposal asleep until the person starts it, and only three at a time", async () => {
    const s = setup();
    const idea = s.made({ proposed: true });
    expect(s.made({ title: "Part", parentId: idea.id }).status).toBe("proposed");
    for (const title of ["C"]) s.made({ title, proposed: true });
    expect(s.create({ title: "D", proposed: true })).toMatchObject({ ok: false });
    s.state.now += 48 * HOUR;
    await s.goals.tick();
    expect(s.started).toEqual([]);
    s.goals.update("b", idea.id, { status: "active" });
    s.state.now += 24 * HOUR;
    await s.goals.tick();
    expect(s.started).toHaveLength(1);
  });

  it("looks for the cause on its last run before stopping, and waits longer after each failed start", async () => {
    const s = setup();
    const goal = s.made();
    for (let i = 0; i < 3; i += 1) { s.state.now += 24 * HOUR; await s.goals.tick(); }
    expect(s.started.map((one) => one.prompt.includes("Find out why first"))).toEqual([false, false, true]);
    s.goals.update("b", goal.id, { note: "found it" });
    s.state.fail = true;
    s.state.now += 24 * HOUR;
    await s.goals.tick();
    s.state.now += HOUR;
    await s.goals.tick();
    expect(s.goals.get(goal.id)!.history.filter((one) => one.kind === "failed")).toHaveLength(1);
    expect(s.goals.get(goal.id)!.nextAt).toBe(s.state.now + 2 * HOUR);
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

  it("asks with options, works on the rest while it waits, and goes on when the person writes", async () => {
    const s = setup();
    const goal = s.made();
    s.goals.update("b", goal.id, { ask: "Which product?", options: ["A", "B", "", "C", "D", "E"] });
    expect(s.goals.get(goal.id)).toMatchObject({ status: "asking", question: { text: "Which product?", options: ["A", "B", "C", "D"] } });
    s.state.now += 24 * HOUR;
    await s.goals.tick();
    expect(s.started).toHaveLength(1);
    expect(s.started[0]!.prompt).toContain("has not answered this yet: Which product?");
    expect(s.goals.get(goal.id)).toMatchObject({ status: "asking", question: { text: "Which product?" } });
    for (let i = 0; i < 9; i += 1) { s.state.now += 24 * HOUR; await s.goals.tick(); }
    expect(s.started).toHaveLength(3);
    s.state.wrote = s.state.now;
    await s.goals.tick();
    expect(s.goals.get(goal.id)).toMatchObject({ status: "active" });
    expect(s.goals.get(goal.id)!.question).toBeUndefined();
  });

  it("rests after three wakes that moved nothing, then tries once more in another way, and never gives up", async () => {
    const s = setup();
    const goal = s.made({ everyHours: 24 });
    const day = async () => { s.state.now = s.goals.get(goal.id)!.nextAt!; await s.goals.tick(); };
    await day(); await day();
    s.goals.update("b", goal.id, { progress: 20, note: "Listed five products" });
    await day(); await day(); await day(); await day();
    expect(s.started).toHaveLength(5);
    expect(s.goals.get(goal.id)).toMatchObject({ status: "stalled", progress: 20 });
    expect(s.goals.nextDueAt()).toBe(s.state.now + LONG_GOAL_RETRY_HOURS * HOUR);
    await day();
    expect(s.started).toHaveLength(6);
    expect(s.started[5]!.prompt).toContain("change the way you work");
    await day();
    expect(s.goals.get(goal.id)!.status).toBe("stalled");
    await day();
    s.goals.update("b", goal.id, { progress: 30, note: "Sold the first one" });
    expect(s.goals.get(goal.id)).toMatchObject({ status: "active", idleWakes: 0, progress: 30 });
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
