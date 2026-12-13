import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

import { AGENT_BRANCH_PREFIX, MAX_ATTEMPTS, refusals } from "./self-improve-guard.mjs";

const fix = `${AGENT_BRANCH_PREFIX}slow-turns`;

describe("self-improvement guard", () => {
  it("leaves every branch that is not the agent's alone", () => {
    expect(refusals("claude/anything", "main", ["server/host/check-work.ts"])).toBeNull();
  });

  it("lets the agent change product code", () => {
    expect(refusals(fix, "main", ["server/index.ts", "src/components/ChatView.tsx", "docs/sentinel.md"])).toEqual([]);
  });

  it.each([
    ["server/turn-prompt-budget.test.ts", "tests"],
    ["server/check-work.e2e.test.ts", "tests"],
    ["evals/live/scenarios/live-acts-now-file.json", "evals"],
    ["server/host/check-work.ts", "evaluator"],
    ["server/safety-floor.ts", "safety brakes"],
    ["server/spend.ts", "safety brakes"],
    ["server/server-update.ts", "update and merge gate"],
    ["deploy/update-runner.sh", "update and merge gate"],
    [".github/workflows/ci.yml", "CI"],
    ["scripts/self-improve-guard.mjs", "CI"],
    ["vitest.config.ts", "test and lint setup"],
    ["package.json", "test and lint setup"],
  ])("refuses %s (%s)", (path, why) => {
    const out = refusals(fix, "main", ["server/index.ts", path])!;
    expect(out).toHaveLength(1);
    expect(out[0]).toContain(path);
    expect(out[0]).toContain(why);
  });

  it("refuses work aimed anywhere but a pull request to main", () => {
    expect(refusals(fix, "release", [])).toEqual(["base is release: the agent's pull requests go to main, for the owner to merge"]);
  });

  it("stops after its tries: more commits than that go back to the owner", () => {
    expect(refusals(fix, "main", ["server/index.ts"], MAX_ATTEMPTS)).toEqual([]);
    expect(refusals(fix, "main", ["server/index.ts"], MAX_ATTEMPTS + 1)).toEqual([`${MAX_ATTEMPTS + 1} tries: the agent gets ${MAX_ATTEMPTS}, then the owner decides`]);
  });

  it("runs from the base branch's copy, so a pull request cannot edit its way past it", () => {
    const flow = parse(readFileSync(new URL("../.github/workflows/self-improve-guard.yml", import.meta.url), "utf8"));
    // This repository does not allow pull_request_target, so the workflow runs on pull_request and runs the base commit's guard, never the pull request's.
    expect(Object.keys(flow.on)).toEqual(["pull_request"]);
    const steps = flow.jobs.guard.steps as Array<{ uses?: string; with?: Record<string, unknown>; run?: string }>;
    const checkout = steps.find((step) => step.uses?.startsWith("actions/checkout"))!;
    expect(checkout.with?.ref).toBe("${{ github.event.pull_request.base.sha }}");
    expect(steps.some((step) => step.run?.includes('git show "$BASE_SHA:scripts/self-improve-guard.mjs"'))).toBe(true);
    expect(flow.permissions).toEqual({ contents: "read" });
  });
});
