// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { LongGoal } from "../../../shared/long-goals";
import type { Bot } from "@/state/store";

const sent: unknown[] = [];
const calls: Array<{ path: string; method?: string; body?: string }> = [];
let goals: LongGoal[] = [];
let failing = false;
vi.mock("@/state/store", async (original) => ({
  ...(await original<typeof import("@/state/store")>()),
  api: async (path: string, init?: { method?: string; body?: string }) => {
    calls.push({ path, method: init?.method, body: init?.body });
    if (failing) throw new Error("down");
    return { goals };
  },
}));
vi.mock("@/state/store-select", async (original) => ({ ...(await original<typeof import("@/state/store-select")>()), useStoreDispatch: () => (action: unknown) => { sent.push(action); } }));
const { GoalsPage, inOrder } = await import("./GoalsPage");

const bot = { id: "b1", name: "Nela", threadId: "t1", busy: false } as unknown as Bot;
const goal = (over: Partial<LongGoal>): LongGoal => ({
  id: "g1", botId: "b1", threadId: "t1", title: "Ten orders a day", outcome: "Ten a day", category: "money", status: "active", progress: 20,
  everyHours: 24, history: [{ at: 1, kind: "created" }], createdAt: 1, updatedAt: 1, ...over,
});
let root: Root, host: HTMLElement;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  calls.length = 0; failing = false; goals = [];
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
const render = () => act(async () => root.render(createElement(GoalsPage, { bot })));
const press = (label: string) => act(async () => [...host.querySelectorAll("button")].find((one) => one.textContent === label || one.getAttribute("aria-label") === label)!.click());

describe("the Goals page", () => {
  it("says how to start when there are none, and offers a retry when they cannot be read", async () => {
    await render();
    expect(host.textContent).toContain("Tell Nela what you want to reach");
    failing = true;
    await act(async () => root.render(createElement(GoalsPage, { bot: { ...bot, busy: true } as Bot })));
    expect(host.textContent).toContain("Couldn't load the goals");
    failing = false;
    await press("Try again");
    expect(host.textContent).not.toContain("Couldn't load");
  });

  it("shows progress, a question with its options, and pauses, drops and then deletes a goal", async () => {
    goals = [goal({ trial: { text: "Shorter titles, compare clicks", at: 1 }, history: [{ at: 1, kind: "learned", text: "Photos first sells more" }] }), goal({ id: "g2", title: "Pick a supplier", status: "asking", question: { text: "Which one?", options: ["A", "B"], at: 1 } }), goal({ id: "g3", title: "Old", status: "dropped" })];
    await render();
    expect(host.querySelector("progress")!.getAttribute("aria-label")).toBe("Progress of Ten orders a day");
    expect(host.textContent).toContain("Which one?");
    expect(host.textContent).toContain("Trying: Shorter titles, compare clicks");
    expect(host.textContent).toContain("Learned · Photos first sells more");
    await press("B");
    expect(sent).toContainEqual({ type: "send", botId: "b1", threadId: "t1", text: "Pick a supplier: B" });
    await press("Pause");
    expect(calls.at(-2)).toMatchObject({ path: "/api/long-goals/g1", method: "PATCH", body: '{"status":"paused"}' });
    await press("Every hour");
    expect(calls.at(-2)).toMatchObject({ path: "/api/long-goals/g1", method: "PATCH", body: '{"everyHours":1}' });
    await press("Only prepare");
    expect(calls.at(-2)).toMatchObject({ path: "/api/long-goals/g1", body: '{"level":"prepare"}' });
    await press("Remove Ten orders a day");
    expect(calls.at(-2)).toMatchObject({ method: "PATCH", body: '{"status":"dropped"}' });
    await press("Remove Old");
    expect(calls.at(-2)).toMatchObject({ path: "/api/long-goals/g3", method: "DELETE" });
  });

  it("starts a proposed goal, and shows the plan", async () => {
    goals = [goal({ status: "proposed", plan: [{ text: "Look at prices", done: true }, { text: "Write to suppliers", done: false }] })];
    await render();
    expect(host.textContent).toContain("Proposed: waits for you");
    expect(host.textContent).toContain("2. Write to suppliers");
    await press("Start");
    expect(calls.at(-2)).toMatchObject({ path: "/api/long-goals/g1", body: '{"status":"active"}' });
  });

  it("puts sub-goals under their parent, and keeps one whose parent is gone", () => {
    expect(inOrder([goal({ id: "c", parentId: "p" }), goal({ id: "x", parentId: "gone" }), goal({ id: "p" })]).map((one) => one.id)).toEqual(["x", "p", "c"]);
  });
});
