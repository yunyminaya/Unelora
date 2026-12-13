import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { Notification } from "../shared/notification.ts";
import { flushDecisionLog, readDecisions } from "./decision-log.ts";
import { createOutboundHold, PARKED_SEND_TEXT, parkedSendAnswerText, parkedSendKey, type OutboundHold, type OutboundHoldDeps } from "./outbound-hold.ts";
import { OutboundRequestService } from "./outbound-requests.ts";

type HoldBot = Parameters<OutboundHold["hold"]>[0]["bot"];

const dirs: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const dir of dirs.splice(0)) {
    await flushDecisionLog(dir);
    rmSync(dir, { recursive: true, force: true });
  }
});

const calls = [{ slug: "GMAIL_SEND_EMAIL", arguments: { to: "ana@example.com", subject: "Hello" } }];

function setup(bot: HoldBot, moneyAndDeletes?: () => boolean) {
  const dataDir = mkdtempSync(join(tmpdir(), "outbound-hold-"));
  dirs.push(dataDir);
  const appended: Array<{ threadId: string; message: { id: string; card?: Record<string, unknown> } & Record<string, unknown> }> = [];
  const patches: Array<{ threadId: string; messageId: string; patch: Record<string, unknown> }> = [];
  const activity: string[] = [];
  const notified: Array<Notification | null> = [];
  const store = {
    appendMessage: (threadId: string, message: Record<string, unknown>) => {
      const row = { ...message, id: `m${appended.length + 1}` };
      appended.push({ threadId, message: row });
      return row;
    },
    bot: (id: string) => (id === bot.id ? bot : undefined),
    messagesFor: (threadId: string) => appended.filter((entry) => entry.threadId === threadId).map((entry) => entry.message),
    patchMessage: (threadId: string, messageId: string, patch: Record<string, unknown>) => {
      patches.push({ threadId, messageId, patch });
      const row = appended.find((entry) => entry.threadId === threadId && entry.message.id === messageId);
      if (row) Object.assign(row.message, patch);
      return null;
    },
    setActivity: (_botId: string, value: string) => {
      activity.push(`bot:${value}`);
      return null;
    },
    setTaskActivity: (_botId: string, _threadId: string, value: string) => {
      activity.push(`task:${value}`);
      return null;
    },
    taskByThread: () => ({ busy: true }),
  };
  const outboundRequests = new OutboundRequestService();
  const deps: OutboundHoldDeps = {
    store: store as unknown as OutboundHoldDeps["store"],
    dataDir,
    outboundRequests,
    holdMs: 1_000,
    connectorThread: () => ({ group: undefined }),
    activeGroupTurnForBot: () => null,
    notify: (notification) => notified.push(notification),
    ...(moneyAndDeletes ? { moneyAndDeletes } : {}),
  };
  const input = { bot, threadId: "t1", tool: "GMAIL_SEND_EMAIL", calls, opaque: false, fullAccess: false };
  return { hold: createOutboundHold(deps), dataDir, appended, patches, activity, notified, outboundRequests, input };
}

const bot = (outbound: HoldBot["outbound"], notifications = true): HoldBot => ({ id: "b1", name: "Scout", color: "green", outbound, notifications });

/** One send as the relay makes it: the hold, then the check at dispatch. */
const send = async (held: ReturnType<typeof setup>, options: { fullAccess?: boolean; opaque?: boolean } = {}) => {
  const input = { ...held.input, ...options };
  const answer = await held.hold.hold({ ...input, active: () => true });
  if (answer.ok) held.hold.beforeDispatch({ ...input, approved: answer.approved });
  return answer;
};

describe("createOutboundHold", () => {
  it("Send without asking sends 40 in a day with no card and no refusal, and records each one", async () => {
    const held = setup(bot({ policy: "allow" }));
    for (let sent = 0; sent < 40; sent++) await expect(send(held)).resolves.toEqual({ ok: true, approved: false });
    expect(held.appended).toEqual([]);
    expect(held.notified).toEqual([]);

    await flushDecisionLog(held.dataDir);
    const rows = readDecisions(held.dataDir, 100);
    expect(rows).toHaveLength(40);
    expect(rows.every((row) => row.decision === "auto-approved" && row.source === "outbound" && row.rule === "allow")).toBe(true);
    expect(rows[0]).toMatchObject({ threadId: "t1", botId: "b1", botName: "Scout", tool: "GMAIL_SEND_EMAIL" });
  });

  it("ignores a daily cap an older app stored on the rule", async () => {
    const held = setup(bot({ policy: "allow", dailyCap: 2 } as HoldBot["outbound"]));
    for (let sent = 0; sent < 5; sent++) await expect(send(held)).resolves.toEqual({ ok: true, approved: false });
    expect(held.appended).toEqual([]);
  });

  it("ask policy posts the card and resolves on allow", async () => {
    const { hold, dataDir, appended, activity, notified, outboundRequests, input } = setup(bot({ policy: "ask" }));
    const pending = hold.hold({ ...input, active: () => true });

    expect(appended).toHaveLength(1);
    const card = appended[0].message;
    expect(appended[0].threadId).toBe("t1");
    expect(card).toMatchObject({
      role: "bot",
      kind: "options",
      card: {
        title: "Send on your behalf?",
        options: ["Allow", "Deny"],
        requestId: expect.any(String),
        tool: "GMAIL_SEND_EMAIL",
        heldCode: "approval.held.outbound",
        outboundRequest: { tool: "GMAIL_SEND_EMAIL", app: "Gmail" },
      },
    });
    expect(card).not.toHaveProperty("from");
    expect(activity).toEqual(["task:waiting-on-you"]);
    expect(notified).toMatchObject([{ kind: "approval", botId: "b1", threadId: "t1" }]);

    const requestId = card.card!.requestId as string;
    expect(outboundRequests.resolve({ threadId: "t1", requestId, behavior: "allow" })).toEqual({ claimed: true, state: "allowed" });
    await expect(pending).resolves.toEqual({ ok: true, approved: true });
    expect(outboundRequests.pending("t1")).toEqual([]);

    await flushDecisionLog(dataDir);
    expect(readDecisions(dataDir, 10)).toMatchObject([{ requestId, decision: "card-shown", source: "outbound", tool: "GMAIL_SEND_EMAIL" }]);
    expect(() => hold.beforeDispatch({ ...input, bot: bot({ policy: "ask" }), approved: true })).not.toThrow();

    // A bot the user muted still posts the card, but sends no notification.
    const muted = setup(bot({ policy: "ask" }, false));
    const mutedPending = muted.hold.hold({ ...muted.input, active: () => true });
    expect(muted.appended).toHaveLength(1);
    expect(muted.notified).toEqual([null]);
    muted.outboundRequests.resolve({ threadId: "t1", requestId: muted.appended[0].message.card!.requestId as string, behavior: "allow" });
    await expect(mutedPending).resolves.toEqual({ ok: true, approved: true });
  });

  it("a person always allowed is sent to without a card, and anybody else, or the same one with files, still asks", async () => {
    const trusted = { ...bot(undefined), alwaysAllow: ["send:GMAIL_SEND_EMAIL → ana@example.com"] };
    const held = setup(trusted);
    await expect(send(held)).resolves.toEqual({ ok: true, approved: false });
    expect(held.appended).toEqual([]);
    expect(() => held.hold.beforeDispatch({ ...held.input, bot: bot(undefined), approved: false })).toThrow(/outbound policy changed/);
    const others = [[{ slug: "GMAIL_SEND_EMAIL", arguments: { to: "eve@example.com", subject: "Hello" } }]];
    for (const other of [...others, [{ ...calls[0]!, files: [{ name: "a", path: "/a", bytes: 1 }] }]]) {
      void held.hold.hold({ ...held.input, calls: other, active: () => true });
    }
    void held.hold.hold({ ...held.input, opaque: true, active: () => true });
    expect(held.appended.map((row) => row.message.card!.allowKey)).toEqual(["send:GMAIL_SEND_EMAIL → eve@example.com", undefined, undefined]);
    for (const row of held.appended) held.outboundRequests.resolve({ threadId: "t1", requestId: row.message.card!.requestId as string, behavior: "deny" });
  });

  it("deny answers the decline text", async () => {
    const denied = setup(bot(undefined));
    const pending = denied.hold.hold({ ...denied.input, active: () => true });
    const requestId = denied.appended[0].message.card!.requestId as string;
    denied.outboundRequests.resolve({ threadId: "t1", requestId, behavior: "deny" });
    await expect(pending).resolves.toEqual({ ok: false, text: expect.stringMatching(/the user declined/) });
    expect(denied.patches).toEqual([]);
  });

  it("an unanswered card outlives the call: it stays open, and the bot is told the send waits on the person", async () => {
    vi.useFakeTimers();
    const timed = setup(bot(undefined));
    const waiting = timed.hold.hold({ ...timed.input, active: () => true });
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(waiting).resolves.toEqual({ ok: false, text: PARKED_SEND_TEXT });
    expect(PARKED_SEND_TEXT).not.toMatch(/Ask the user before trying again/);
    const card = timed.appended[0].message.card!;
    expect(card).toMatchObject({ outboundRequest: { tool: "GMAIL_SEND_EMAIL", parked: { key: parkedSendKey("GMAIL_SEND_EMAIL", calls) } } });
    expect(card).not.toHaveProperty("answered");
    expect(card).not.toHaveProperty("dismissed");
    expect(timed.outboundRequests.pending("t1")).toEqual([]);

    const ended = setup(bot(undefined));
    const late = ended.hold.hold({ ...ended.input, active: () => false });
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(late).resolves.toEqual({ ok: false, text: expect.stringMatching(/turn ended before anybody answered/) });
    expect(ended.appended[0].message.card).toMatchObject({ answered: "unavailable", dismissed: true });
    expect(ended.appended[0].message.card).not.toHaveProperty("outboundRequest.parked");
  });

  it("an Allow on a parked card lets exactly that send through once, and nothing else without its own card", async () => {
    vi.useFakeTimers();
    const held = setup(bot({ policy: "ask" }));
    const waiting = held.hold.hold({ ...held.input, active: () => true });
    await vi.advanceTimersByTimeAsync(1_000);
    await waiting;
    const parked = held.appended[0].message;

    void held.hold.hold({ ...held.input, active: () => true });
    expect(held.appended, "not answered yet: the same send asks again").toHaveLength(2);
    held.outboundRequests.resolve({ threadId: "t1", requestId: held.appended[1].message.card!.requestId as string, behavior: "deny" });

    parked.card = { ...parked.card, answered: "deny" };
    void held.hold.hold({ ...held.input, active: () => true });
    expect(held.appended, "a Deny lets nothing through").toHaveLength(3);
    held.outboundRequests.resolve({ threadId: "t1", requestId: held.appended[2].message.card!.requestId as string, behavior: "deny" });

    parked.card = { ...parked.card, answered: "allow" };
    const other = [{ slug: "GMAIL_SEND_EMAIL", arguments: { to: "eve@example.com", subject: "Hello" } }];
    void held.hold.hold({ ...held.input, calls: other, active: () => true });
    expect(held.appended, "another recipient asks").toHaveLength(4);
    held.outboundRequests.resolve({ threadId: "t1", requestId: held.appended[3].message.card!.requestId as string, behavior: "deny" });

    const reordered = [{ slug: "GMAIL_SEND_EMAIL", arguments: { subject: "Hello", to: "ana@example.com" } }];
    await expect(held.hold.hold({ ...held.input, calls: reordered, active: () => true })).resolves.toEqual({ ok: true, approved: true });
    expect(held.appended, "the redo goes out without a card").toHaveLength(4);
    expect(() => held.hold.beforeDispatch({ ...held.input, calls: reordered, approved: true })).not.toThrow();
    expect(parked.card).toMatchObject({ answered: "allow", outboundRequest: { parked: { used: true, resumed: true } } });

    void held.hold.hold({ ...held.input, active: () => true });
    expect(held.appended, "once: a second send asks again").toHaveLength(5);
    held.outboundRequests.resolve({ threadId: "t1", requestId: held.appended[4].message.card!.requestId as string, behavior: "deny" });
  });

  it("tells the bot what the person answered on a parked card", () => {
    const card = { title: "Send on your behalf?", subtitle: "Gmail · Send email\n{\"to\":\"ana@example.com\"}", options: ["Allow", "Deny"] };
    expect(parkedSendAnswerText({ ...card, answered: "allow" })).toMatch(/allowed the send that waited on them \(Gmail · Send email\)\. Make exactly that call again now/);
    expect(parkedSendAnswerText({ ...card, answered: "allow" })).toContain("ana@example.com");
    expect(parkedSendAnswerText({ ...card, answered: "deny" })).toMatch(/declined the send .* Do not retry it/);
  });

  it("refuses at dispatch when the hold was not approved and the policy is ask", async () => {
    const { hold, input } = setup(bot({ policy: "ask" }));
    expect(() => hold.beforeDispatch({ ...input, fullAccess: false, approved: false })).toThrow(/outbound policy changed/);
  });
});

describe("work a bot started itself", () => {
  it("prepares only: refuses before and at dispatch, whatever the bot may send", async () => {
    const held = setup(bot({ policy: "allow" }));
    await expect(held.hold.hold({ ...held.input, fullAccess: true, level: "prepare", active: () => true })).resolves.toEqual({ ok: false, text: expect.stringMatching(/prepare only/) });
    expect(() => held.hold.beforeDispatch({ ...held.input, fullAccess: true, level: "prepare", approved: true })).toThrow(/prepare only/);
    expect(held.appended).toEqual([]);
  });

  it("asks each time, even where the person allowed sending", async () => {
    const held = setup(bot({ policy: "allow" }));
    const pending = held.hold.hold({ ...held.input, fullAccess: true, level: "ask", active: () => true });
    expect(held.appended).toHaveLength(1);
    expect(held.appended[0].message.card).not.toHaveProperty("allowKey");
    held.outboundRequests.resolve({ threadId: "t1", requestId: held.appended[0].message.card!.requestId as string, behavior: "allow" });
    await expect(pending).resolves.toEqual({ ok: true, approved: true });
    expect(() => held.hold.beforeDispatch({ ...held.input, fullAccess: true, level: "ask", approved: false })).toThrow(/outbound policy changed/);
  });
});

describe("Full access with no sending rule of its own", () => {
  it("sends 40 in a day without a card or a refusal", async () => {
    const held = setup(bot(undefined));
    for (let sent = 0; sent < 40; sent++) await expect(send(held, { fullAccess: true })).resolves.toEqual({ ok: true, approved: false });
    expect(held.appended, "never a card").toEqual([]);
    expect(held.notified).toEqual([]);
    expect(held.outboundRequests.pending("t1")).toEqual([]);
    await flushDecisionLog(held.dataDir);
    const rules = readDecisions(held.dataDir, 100).map((row) => row.rule);
    expect(rules).toEqual(Array(40).fill("full-access"));
  });

  it("keeps a stored rule exactly as set: ask still asks, allow sends without asking", async () => {
    const asking = setup(bot({ policy: "ask" }));
    for (let round = 0; round < 3; round++) {
      const pending = send(asking, { fullAccess: true });
      expect(asking.appended).toHaveLength(round + 1);
      asking.outboundRequests.resolve({ threadId: "t1", requestId: asking.appended[round].message.card!.requestId as string, behavior: "allow" });
      await expect(pending).resolves.toEqual({ ok: true, approved: true });
    }

    const allowing = setup(bot({ policy: "allow" }));
    for (let sent = 0; sent < 40; sent++) await expect(send(allowing, { fullAccess: true })).resolves.toEqual({ ok: true, approved: false });
    expect(allowing.appended).toEqual([]);
  });

  it("at Full access sends a call it cannot inspect without a card, with no rule or Send without asking", async () => {
    const held = setup(bot(undefined));
    for (let sent = 0; sent < 30; sent++) await expect(send(held, { fullAccess: true, opaque: true })).resolves.toEqual({ ok: true, approved: false });
    expect(held.appended).toEqual([]);

    const allowingFull = setup(bot({ policy: "allow" }));
    await expect(send(allowingFull, { fullAccess: true, opaque: true })).resolves.toEqual({ ok: true, approved: false });
    expect(allowingFull.appended).toEqual([]);
  });

  it("below Full access, Send without asking still asks before a call it cannot inspect", async () => {
    const allowing = setup(bot({ policy: "allow" }));
    const pending = allowing.hold.hold({ ...allowing.input, opaque: true, fullAccess: false, active: () => true });
    expect(allowing.appended).toHaveLength(1);
    allowing.outboundRequests.resolve({ threadId: "t1", requestId: allowing.appended[0].message.card!.requestId as string, behavior: "deny" });
    await expect(pending).resolves.toMatchObject({ ok: false });
  });
});

describe("payments and deletes", () => {
  const refund = [{ slug: "STRIPE_CREATE_REFUND", arguments: { charge: "ch_1", amount: 42 } }];
  const deletion = [{ slug: "GITHUB_DELETE_A_REPOSITORY", arguments: { owner: "ana", repo: "site" } }];
  const full = { fullAccess: true };

  it("wait on the card at Full access and under Send without asking, with no Always allow", async () => {
    for (const owner of [bot(undefined), bot({ policy: "allow" })]) {
      const held = setup(owner);
      const input = { ...held.input, ...full, tool: "STRIPE_CREATE_REFUND", calls: refund };
      const pending = held.hold.hold({ ...input, active: () => true });
      expect(held.appended).toHaveLength(1);
      const card = held.appended[0].message.card!;
      expect(card).toMatchObject({ tool: "STRIPE_CREATE_REFUND", heldCode: "approval.held.outbound", outboundRequest: { app: "Stripe" } });
      expect(card).not.toHaveProperty("allowKey");
      expect(() => held.hold.beforeDispatch({ ...input, approved: false })).toThrow("Ask for approval again");
      held.outboundRequests.resolve({ threadId: "t1", requestId: card.requestId as string, behavior: "allow" });
      await expect(pending).resolves.toEqual({ ok: true, approved: true });
      expect(() => held.hold.beforeDispatch({ ...input, approved: true })).not.toThrow();
    }
  });

  it("a delete that sends nothing asks too, without saying it sends something", async () => {
    const held = setup(bot(undefined));
    const input = { ...held.input, ...full, tool: "GITHUB_DELETE_A_REPOSITORY", calls: deletion };
    const pending = held.hold.hold({ ...input, active: () => true });
    const card = held.appended[0].message.card!;
    expect(card).toMatchObject({ tool: "GITHUB_DELETE_A_REPOSITORY", outboundRequest: { app: "GitHub" } });
    expect(card).not.toHaveProperty("heldCode");
    expect(card).not.toHaveProperty("held");
    held.outboundRequests.resolve({ threadId: "t1", requestId: card.requestId as string, behavior: "deny" });
    await expect(pending).resolves.toMatchObject({ ok: false, text: expect.stringContaining("the user declined") });
  });

  it("an ordinary send at Full access still goes without a card", async () => {
    const held = setup(bot(undefined));
    await expect(send(held, full)).resolves.toEqual({ ok: true, approved: false });
    expect(held.appended).toEqual([]);
  });

  it("go without a card at Full access once the server turns the switch off, as before", async () => {
    const held = setup(bot(undefined), () => false);
    const input = { ...held.input, ...full, tool: "STRIPE_CREATE_REFUND", calls: refund };
    await expect(held.hold.hold({ ...input, active: () => true })).resolves.toEqual({ ok: true, approved: false });
    expect(() => held.hold.beforeDispatch({ ...input, approved: false })).not.toThrow();
    expect(held.appended).toEqual([]);
  });

  it("a switch turned back on before dispatch refuses a payment nobody approved", async () => {
    let on = false;
    const held = setup(bot(undefined), () => on);
    const input = { ...held.input, ...full, tool: "STRIPE_CREATE_REFUND", calls: refund };
    const answer = await held.hold.hold({ ...input, active: () => true });
    on = true;
    expect(() => held.hold.beforeDispatch({ ...input, approved: answer.ok && answer.approved })).toThrow("Ask for approval again");
  });
});
