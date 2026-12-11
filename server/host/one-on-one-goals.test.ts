// A one-on-one goal's step against fake deps. The chat looks free, yet startTurn keeps refusing the
// turn as busy: the step retries, and once the retries have filled the wait cap the run ends blocked,
// as a busy wait does, instead of spinning forever. A lost race followed by a busy chat shares that one
// cap. A single lost race still retries, and the goal finishes on the done marker.
import { afterEach, describe, expect, it, vi } from "vitest";

import type { HostTurnResult } from "../coordinator.ts";
import { GROUP_GOAL_CONTROL_CLOSE, GROUP_GOAL_CONTROL_OPEN, GROUP_GOAL_MAX_TURNS, GROUP_GOAL_NO_PROGRESS_TURNS, GROUP_GOAL_WAIT_MAX_MS, type GoalRunEnd } from "../group-goal-run.ts";
import type { BotRecord, Message, TaskRecord } from "../store.ts";
import { createGoalCards, type LiveGoalRun } from "./goal-cards.ts";
import { createGoalTurns, type GoalLeadTurn } from "./goal-turns.ts";
import { createOneOnOneGoals } from "./one-on-one-goals.ts";

// A one-second cap: the real half hour is thousands of retries, each a timer round of its own.
vi.mock("../group-goal-run.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../group-goal-run.ts")>()),
  GROUP_GOAL_WAIT_MAX_MS: 1_000,
}));

const DONE = `${GROUP_GOAL_CONTROL_OPEN}{"status":"completed","detail":"Done."}${GROUP_GOAL_CONTROL_CLOSE}`;
const refused = (code: string) => Object.assign(new Error("this thread is already working"), { code });

/** A goal in a chat whose startTurn is scripted; the real goal-turns hold the lead, so a reply can be filled in. */
function goalChat(startTurn: (call: number, lead: GoalLeadTurn, settle: (outcome: HostTurnResult) => void) => Promise<unknown>, canStart: () => boolean = () => true) {
  const run: LiveGoalRun = {
    runId: "r",
    cardMessageId: "card",
    goal: "Fix the build",
    coordinatorBotId: "b",
    coordinatorName: "Solo",
    turnCount: 0,
    maxTurns: GROUP_GOAL_MAX_TURNS,
    startedAt: 0,
    finished: false,
  };
  const finished: Array<{ status: GoalRunEnd; detail: string }> = [];
  const ends: Array<string | undefined> = [];
  const turns = createGoalTurns({ retireProviderTurn() {} });
  let lead!: GoalLeadTurn;
  let starts = 0;
  let botChanged: ((change: { type: "bot"; botId: string }) => void) | undefined;
  createOneOnOneGoals({
    store: {
      bot: () => ({ id: "b", name: "Solo" } as BotRecord),
      taskByThread: () => ({} as TaskRecord),
      appendMessage: () => ({ id: "m1" } as Message),
      messagesFor: () => [],
      onChange: (listener) => { botChanged = listener as typeof botChanged; return () => {}; },
      titleTaskFromFirstMessage: () => null,
    },
    cards: {
      start: () => run,
      progress: () => {},
      // As the real cards do, keep the first end; the run's own cleanup reports a second one.
      finish: (_threadId, _run, status, detail) => {
        if (run.finished) return;
        run.finished = true;
        finished.push({ status, detail });
      },
      resume: () => null,
      close: () => {},
    },
    turns: {
      ...turns,
      begin: (threadId) => (lead = turns.begin(threadId)),
      end: (threadId, turn, outcome) => {
        ends.push(outcome);
        turns.end(threadId, turn, outcome);
      },
    },
    canStart,
    isUnattended: () => false,
    startTurn: (_botId, _text, opts) => startTurn(++starts, lead, opts.onSettled),
  }).start("b", "t", "Fix the build");
  // The store's change event for the bot, as the real store fires it when the bot's turn ends.
  return { run, finished, ends, starts: () => starts, botChanged: () => botChanged?.({ type: "bot", botId: "b" }) };
}

describe("a one-on-one goal whose turn keeps losing its slot", () => {
  afterEach(() => vi.useRealTimers());

  it.each(["thread_busy", "thread_limit"])("ends blocked once the %s retries fill the wait cap, instead of retrying forever", async (code) => {
    vi.useFakeTimers();
    const chat = goalChat(() => Promise.reject(refused(code)));
    await vi.advanceTimersByTimeAsync(GROUP_GOAL_WAIT_MAX_MS + 1_000);
    expect(chat.finished).toEqual([
      { status: "blocked", detail: expect.stringMatching(/^Solo stayed busy for \d+ minutes? — send the goal again when they are free\.$/) },
    ]);
    expect(chat.run.turnCount).toBe(0);
    const starts = chat.starts();
    expect(starts).toBeGreaterThan(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(chat.starts()).toBe(starts);
    expect(new Set(chat.ends)).toEqual(new Set(["busy"]));
  });

  it("shares one wait cap between a lost slot and the busy wait after it", async () => {
    vi.useFakeTimers();
    let busy = false;
    const chat = goalChat(() => { busy = true; return Promise.reject(refused("thread_busy")); }, () => !busy);
    // Without one shared cap the busy wait would start its own full cap after the lost slot.
    await vi.advanceTimersByTimeAsync(GROUP_GOAL_WAIT_MAX_MS - 1);
    expect(chat.finished).toEqual([]);
    await vi.advanceTimersByTimeAsync(101);
    expect(chat.finished).toEqual([{ status: "blocked", detail: expect.stringMatching(/^Solo stayed busy/) }]);
    expect(chat.starts()).toBe(1);
    expect(chat.run.turnCount).toBe(0);
  });

  it("starts the turn when the chat frees up just before the shared cap runs out", async () => {
    vi.useFakeTimers();
    let busy = false;
    const chat = goalChat(async (call, lead, settle) => {
      if (call === 1) { busy = true; throw refused("thread_busy"); }
      lead.assistantItems.push(DONE);
      settle({ ok: true, text: "" });
    }, () => !busy);
    await vi.advanceTimersByTimeAsync(GROUP_GOAL_WAIT_MAX_MS - 300);
    busy = false;
    chat.botChanged();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(chat.starts()).toBe(2);
    expect(chat.run.turnCount).toBe(1);
    expect(chat.finished).toEqual([{ status: "completed", detail: "Done." }]);
  });

  it("retries one lost race and finishes on the done marker", async () => {
    vi.useFakeTimers();
    const chat = goalChat(async (call, lead, settle) => {
      if (call === 1) throw refused("thread_busy");
      lead.assistantItems.push(DONE);
      settle({ ok: true, text: "" });
    });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(chat.starts()).toBe(2);
    expect(chat.run.turnCount).toBe(1);
    expect(chat.finished).toEqual([{ status: "completed", detail: "Done." }]);
  });
});

/** A goal in a chat with the real cards: each turn replies with the scripted text after making the scripted tool calls. */
function goalChatWithCards(reply: (call: number, instructions: string) => { text: string; tools: number }) {
  const messages: Message[] = [];
  let next = 0;
  const store = {
    bot: () => ({ id: "b", name: "Solo", color: "blue" } as BotRecord),
    taskByThread: () => ({} as TaskRecord),
    appendMessage: (_threadId: string, message: Partial<Message>) => {
      const full = { ...message, id: `m${++next}`, at: Date.now() } as Message;
      messages.push(full);
      return full;
    },
    messagesFor: () => messages,
    patchMessage: (_threadId: string, id: string, patch: Partial<Message>) => {
      const at = messages.findIndex((message) => message.id === id);
      messages[at] = { ...messages[at]!, ...patch } as Message;
      return messages[at]!;
    },
    onChange: () => () => {},
    titleTaskFromFirstMessage: () => null,
  };
  const cards = createGoalCards({ store, routines: () => null, notify: () => {}, routineSourceOwner: () => null, routineSourceThread: () => null });
  const turns = createGoalTurns({ retireProviderTurn() {} });
  let lead!: GoalLeadTurn;
  const calls: Array<{ instructions: string; requestMessageId?: string; origin: unknown }> = [];
  const goals = createOneOnOneGoals({
    store,
    cards,
    turns: { ...turns, begin: (threadId) => (lead = turns.begin(threadId)) },
    canStart: () => true,
    isUnattended: () => false,
    startTurn: async (_botId, instructions, opts) => {
      calls.push({ instructions, requestMessageId: opts.requestMessageId, origin: opts.origin });
      const scripted = reply(calls.length, instructions);
      lead.toolCalls += scripted.tools;
      lead.assistantItems.push(scripted.text);
      opts.onSettled({ ok: true, text: "" });
    },
  });
  const card = () => messages.find((message) => message.kind === "goal.run")!.goalRun!;
  return { goals, calls, card, messages };
}

const keepGoing = (call: number) => `Thinking.\n${GROUP_GOAL_CONTROL_OPEN}{"status":"continue","next":"b","instruction":"Think more ${call}","detail":"Thinking"}${GROUP_GOAL_CONTROL_CLOSE}`;

describe("a one-on-one goal that pauses and is resumed from its card", () => {
  it("pauses after turns with no tool call, then resumes at the turn it reached and finishes", async () => {
    let done = false;
    const chat = goalChatWithCards((call) => ({ text: done ? DONE : keepGoing(call), tools: 0 }));
    const line = chat.goals.start("b", "t", "Fix the build");
    await vi.waitFor(() => expect(chat.card().status).toBe("paused"));
    expect(chat.card()).toMatchObject({ pauseReason: "no-progress", resumable: true, turnCount: GROUP_GOAL_NO_PROGRESS_TURNS });
    expect(chat.calls).toHaveLength(GROUP_GOAL_NO_PROGRESS_TURNS);

    done = true;
    chat.goals.resume("b", "t", chat.card().runId);
    await vi.waitFor(() => expect(chat.card().status).toBe("completed"));
    expect(chat.calls).toHaveLength(GROUP_GOAL_NO_PROGRESS_TURNS + 1);
    const resumedTurn = chat.calls.at(-1)!;
    expect(resumedTurn.instructions).toContain("Harness note: This goal was paused and the person resumed it.");
    expect(resumedTurn.instructions).toContain(`turn ${GROUP_GOAL_NO_PROGRESS_TURNS + 1} of ${GROUP_GOAL_MAX_TURNS}`);
    expect(resumedTurn).toMatchObject({ requestMessageId: line.id, origin: { kind: "outside" } });
    expect(chat.card()).toMatchObject({ turnCount: GROUP_GOAL_NO_PROGRESS_TURNS + 1 });
    expect(chat.messages.filter((message) => message.kind === "goal.run")).toHaveLength(1);
  });

  it("does not pause a run whose turns use tools, and refuses to resume a finished one", async () => {
    let calls = 0;
    const chat = goalChatWithCards((call) => ({ text: ++calls === 4 ? DONE : keepGoing(call), tools: 1 }));
    chat.goals.start("b", "t", "Fix the build");
    await vi.waitFor(() => expect(chat.card().status).toBe("completed"));
    expect(chat.calls).toHaveLength(4);
    expect(() => chat.goals.resume("b", "t", chat.card().runId)).toThrow("can't be picked up again");
  });
});
