import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { countedLineage, createFollowUpBudget, createTurnFollowUp, FOLLOW_UP_LIMITS, FOLLOW_UP_MESSAGES, followUpFacts, nextLevel, requestFollowUp } from "./follow-up-budget.ts";

const HOUR = 3_600_000;
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const tempDir = () => { const dir = mkdtempSync(join(tmpdir(), "omb-follow-ups-")); dirs.push(dir); return dir; };

describe("the follow-up budget", () => {
  it("lets a run set three, each within 24 hours, and its follow-up one level more", () => {
    const budget = createFollowUpBudget({ dataDir: tempDir(), now: () => 0 });
    const run = { run: "routine:r1", level: 0 };
    expect(budget.refusal(run, 24 * HOUR)).toBeNull();
    expect(budget.refusal(run, 24 * HOUR + 1)).toBe(FOLLOW_UP_MESSAGES.far);
    expect(budget.refusal(nextLevel(run), HOUR)).toBeNull();
    expect(budget.refusal(nextLevel(nextLevel(run)), HOUR)).toBe(FOLLOW_UP_MESSAGES.deep);
    for (let one = 0; one < FOLLOW_UP_LIMITS.perRun; one++) budget.spend(one === 2 ? nextLevel(run) : run);
    expect(budget.refusal(run, HOUR)).toBe(FOLLOW_UP_MESSAGES.spent);
    expect(budget.refusal(nextLevel(run), HOUR)).toBe(FOLLOW_UP_MESSAGES.spent);
    expect(budget.refusal({ run: "routine:r2", level: 0 }, HOUR)).toBeNull();
  });

  it("keeps a run's count past a restart, and forgets it a week later", () => {
    const dir = tempDir();
    let clock = 0;
    const run = { run: "handoff:n1", level: 0 };
    const first = createFollowUpBudget({ dataDir: dir, now: () => clock });
    for (let one = 0; one < FOLLOW_UP_LIMITS.perRun; one++) first.spend(run);
    const again = createFollowUpBudget({ dataDir: dir, now: () => clock });
    expect(again.refusal(run, HOUR)).toBe(FOLLOW_UP_MESSAGES.spent);
    clock = 7 * 24 * HOUR + 1;
    expect(again.refusal(run, HOUR)).toBeNull();
  });
});

describe("a turn's follow-up lineage", () => {
  const scheduled = { id: "run-1", outside: false };

  it("is a scheduled routine run's own, never an outside event's", () => {
    expect(followUpFacts({ run: scheduled })).toEqual({ lineage: { run: "routine:run-1", level: 0 }, carried: false });
    expect(followUpFacts({ run: { id: "hook", outside: true } })).toBeNull();
    expect(followUpFacts({ run: null })).toBeNull();
  });

  it("counts handed-on work against its root, only when the person or their routine started it", () => {
    expect(followUpFacts({ handedRoot: { id: "root", personStarted: true, run: null }, run: null })?.lineage).toEqual({ run: "handoff:root", level: 0 });
    expect(followUpFacts({ handedRoot: { id: "root", personStarted: false, run: scheduled }, run: null })?.lineage).toEqual({ run: "routine:run-1", level: 0 });
    expect(followUpFacts({ handedRoot: { id: "root", personStarted: false, run: { id: "hook", outside: true } }, run: null })).toBeNull();
    expect(followUpFacts({ handedRoot: { id: "root", personStarted: false, run: null }, run: scheduled })).toBeNull();
    expect(followUpFacts({ handedRoot: null, run: scheduled })).toBeNull();
  });

  it("keeps what a check-back's record carried, and counts it even where the person's own rules allow the turn", () => {
    const carried = { run: "handoff:root", level: 1 };
    const facts = followUpFacts({ carried, run: null });
    expect(facts).toEqual({ lineage: carried, carried: true });
    expect(countedLineage(facts, null)).toEqual(carried);
    expect(countedLineage(followUpFacts({ run: scheduled }), null)).toBeNull();
    expect(countedLineage(followUpFacts({ run: scheduled }), "refused")).toEqual({ run: "routine:run-1", level: 0 });
    expect(countedLineage(null, "refused")).toBeNull();
  });

  it("travels with its own request's continuations, never into a turn that carries none", () => {
    const carried = { run: "routine:run-1", level: 1 };
    expect(requestFollowUp(carried, undefined)).toEqual({ followUp: carried });
    expect(requestFollowUp(undefined, carried)).toEqual({ followUp: carried });
    expect(requestFollowUp(null, carried)).toEqual({});
    expect(requestFollowUp(undefined, undefined)).toEqual({});
  });

  it("reads a turn's lineage from the host's records", () => {
    const carried = { run: "routine:run-1", level: 1 };
    const nodes: Record<string, { id: string; rootId?: string; threadId: string; origin?: { kind: string } }> = {
      assignment: { id: "assignment", rootId: "root", threadId: "t-handed" },
      root: { id: "root", threadId: "t-root", origin: { kind: "user" } },
    };
    const turnFollowUp = createTurnFollowUp({
      run: (threadId) => threadId === "t-routine" ? { id: "run-2", outside: false } : null,
      assignment: (turn) => turn.roomHandoffId,
      node: (id) => nodes[id],
      request: (threadId) => threadId === "t-carried" ? { followUp: carried, generations: new Set(["g1"]) } : undefined,
    });
    expect(turnFollowUp({ threadId: "t-carried", generation: "g1", depth: 0 })).toEqual({ lineage: carried, carried: true });
    expect(turnFollowUp({ threadId: "t-carried", generation: "g2", depth: 0 })).toBeNull();
    expect(turnFollowUp({ threadId: "t-routine", generation: "g1", depth: 0 })).toEqual({ lineage: { run: "routine:run-2", level: 0 }, carried: false });
    expect(turnFollowUp({ threadId: "t-handed", generation: "g1", depth: 1, roomHandoffId: "assignment" })).toEqual({ lineage: { run: "handoff:root", level: 0 }, carried: false });
    expect(turnFollowUp({ threadId: "t-handed", generation: "g1", depth: 1, roomHandoffId: "gone" })).toBeNull();
    expect(turnFollowUp({ threadId: "t-routine", generation: "g1", depth: 0, externalRuntime: "acp" })).toBeNull();
  });
});
