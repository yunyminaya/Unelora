import { describe, expect, it } from "vitest";

import { GROUP_GOAL_MAX_TURNS, GROUP_GOAL_TURN_CEILING } from "../group-goal-run.ts";
import type { BotRecord, Message } from "../store.ts";
import { createGoalCards } from "./goal-cards.ts";

function cardsInChat() {
  const messages: Message[] = [];
  let next = 0;
  const cards = createGoalCards({
    store: {
      appendMessage: (_threadId, message) => {
        const full = { ...message, id: `m${++next}`, at: Date.now() } as Message;
        messages.push(full);
        return full;
      },
      bot: () => null,
      messagesFor: () => messages,
      patchMessage: (_threadId, id, patch) => {
        const at = messages.findIndex((message) => message.id === id);
        if (at < 0) return null;
        messages[at] = { ...messages[at]!, ...patch } as Message;
        return messages[at]!;
      },
    },
    routines: () => null,
    notify: () => {},
    routineSourceOwner: () => null,
    routineSourceThread: () => null,
  });
  const coordinator = { id: "lead", name: "Lead", color: "blue" } as Pick<BotRecord, "id" | "name" | "color">;
  const card = () => messages.find((message) => message.kind === "goal.run")!.goalRun!;
  return { cards, coordinator, card, messages };
}

describe("goal run cards", () => {
  it("marks a paused run with its reason and offers to resume it", () => {
    const { cards, coordinator, card } = cardsInChat();
    const run = cards.start("t", coordinator, "Ship it", "run-1");
    run.turnCount = 4;
    cards.finish("t", run, "paused", "No progress.", () => true, undefined, "no-progress");
    expect(card()).toMatchObject({ status: "paused", pauseReason: "no-progress", resumable: true, turnCount: 4 });
  });

  it("offers Continue at the turn limit only below the hard ceiling", () => {
    const below = cardsInChat();
    const run = below.cards.start("t", below.coordinator, "Ship it", "run-1");
    below.cards.finish("t", run, "limit-reached", "Limit.", () => true);
    expect(below.card()).toMatchObject({ status: "limit-reached", resumable: true });
    expect(below.card().pauseReason).toBeUndefined();

    const at = cardsInChat();
    const last = at.cards.start("t", at.coordinator, "Ship it", "run-1");
    last.maxTurns = GROUP_GOAL_TURN_CEILING;
    at.cards.finish("t", last, "limit-reached", "Limit.", () => true);
    expect(at.card().resumable).toBeUndefined();

    const done = cardsInChat();
    done.cards.finish("t", done.cards.start("t", done.coordinator, "Ship it", "run-1"), "completed", "Done.", () => true);
    expect(done.card().resumable).toBeUndefined();
  });

  it("resumes a paused run on its own card at the turn it reached", () => {
    const { cards, coordinator, card, messages } = cardsInChat();
    const run = cards.start("t", coordinator, "Ship it", "run-1");
    run.turnCount = 5;
    cards.finish("t", run, "paused", "Restarted.", () => true, undefined, "infra");
    const resumed = cards.resume("t", "run-1", (id) => id === "lead");
    expect(resumed?.run).toMatchObject({ runId: "run-1", cardMessageId: run.cardMessageId, turnCount: 5, maxTurns: GROUP_GOAL_MAX_TURNS, finished: false });
    expect(resumed?.firstNote).toContain("do not rely on memory");
    expect(messages.filter((message) => message.kind === "goal.run")).toHaveLength(1);
    expect(card()).toMatchObject({ status: "working", turnCount: 5, detail: "Lead is picking this goal up again." });
    expect(card().pauseReason).toBeUndefined();
    expect(card().resumable).toBeUndefined();
    expect(cards.resume("t", "run-1", () => true)).toBeNull();
  });

  it("gives a run at its turn limit another batch of turns", () => {
    const { cards, coordinator, card } = cardsInChat();
    const run = cards.start("t", coordinator, "Ship it", "run-1");
    run.turnCount = GROUP_GOAL_MAX_TURNS;
    cards.finish("t", run, "limit-reached", "Limit.", () => true);
    const resumed = cards.resume("t", "run-1", () => true);
    expect(resumed?.run.maxTurns).toBe(2 * GROUP_GOAL_MAX_TURNS);
    expect(resumed?.firstNote).toContain("more turns");
    expect(card()).toMatchObject({ status: "working", turnCount: GROUP_GOAL_MAX_TURNS, maxTurns: 2 * GROUP_GOAL_MAX_TURNS });
  });

  it("refuses a card that cannot be resumed, or whose lead is gone, and leaves it as it was", () => {
    const { cards, coordinator, card } = cardsInChat();
    const run = cards.start("t", coordinator, "Ship it", "run-1");
    cards.finish("t", run, "paused", "Restarted.", () => true, undefined, "infra");
    expect(cards.resume("t", "run-1", () => false)).toBeNull();
    expect(cards.resume("t", "other-run", () => true)).toBeNull();
    expect(card().status).toBe("paused");

    const blocked = cardsInChat();
    blocked.cards.finish("t", blocked.cards.start("t", blocked.coordinator, "Ship it", "run-1"), "blocked", "Stuck.", () => true);
    expect(blocked.cards.resume("t", "run-1", () => true)).toBeNull();
  });

  it("leaves a run working once the app is shutting down, so the next start pauses it", () => {
    const { cards, coordinator, card } = cardsInChat();
    const run = cards.start("t", coordinator, "Ship it", "run-1");
    cards.close();
    cards.finish("t", run, "failed", "The provider went away.", () => true);
    cards.progress("t", run, "Still going.");
    expect(card()).toMatchObject({ status: "working" });
    expect(run.finished).toBe(false);
  });
});
