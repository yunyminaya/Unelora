import { mkdtempSync, rmSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { OptionCardData } from "../../shared/wire.ts";
import { flushDecisionLog, readDecisions } from "../decision-log.ts";
import { OutboundRequestService } from "../outbound-requests.ts";
import { createTrustAnswers, type TrustAnswerDeps } from "./trust-answers.ts";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) {
    await flushDecisionLog(dir);
    rmSync(dir, { recursive: true, force: true });
  }
});

const sendCard = (parked?: { key: string; resumed?: true }): OptionCardData => ({
  title: "Send on your behalf?", subtitle: "Gmail · Send email\n{\"to\":\"ana@example.com\"}", options: ["Allow", "Deny"], requestId: "r1", tool: "GMAIL_SEND_EMAIL",
  outboundRequest: { tool: "GMAIL_SEND_EMAIL", app: "Gmail", ...(parked ? { parked } : {}) },
});

function setup(card: OptionCardData, parkedTurn: boolean) {
  const dataDir = mkdtempSync(join(tmpdir(), "trust-answers-"));
  dirs.push(dataDir);
  const rows = [{ id: "m1", role: "bot", kind: "options", card }];
  const told: string[] = [];
  const deps: TrustAnswerDeps = {
    store: {
      messagesFor: () => rows,
      bot: () => undefined,
      botByThread: () => ({ id: "b1", name: "Scout" }),
      patchMessage: (_threadId: string, id: string, patch: Record<string, unknown>) => { Object.assign(rows.find((row) => row.id === id)!, patch); return null; },
    } as unknown as TrustAnswerDeps["store"],
    dataDir,
    teamMemoryRequests: { resolve: () => null },
    outsideWrites: { resolve: () => null },
    outboundRequests: new OutboundRequestService(),
    answerCardNode: (_threadId, messageId, text) => {
      expect(messageId).toBe("m1");
      told.push(text);
      return parkedTurn;
    },
  };
  const replies: unknown[] = [];
  const res = { writeHead: () => res, end: (body: string) => { replies.push(JSON.parse(body)); return res; }, setHeader: () => res } as unknown as ServerResponse;
  const { resolveAndSendTrust } = createTrustAnswers(deps);
  return { answer: (behavior: "allow" | "deny") => resolveAndSendTrust(res, "t1", "r1", behavior), rows, told, replies, dataDir };
}

describe("a send card that outlived its call", () => {
  it("records the Allow and hands it to the turn parked on the card", async () => {
    const one = setup(sendCard({ key: "k" }), true);
    expect(one.answer("allow")).toBe(true);
    expect(one.replies).toEqual([{ ok: true, outcome: "allowed-once" }]);
    expect(one.rows[0].card).toMatchObject({ answered: "allow", outboundRequest: { parked: { key: "k", resumed: true } } });
    expect(one.told).toHaveLength(1);
    expect(one.told[0]).toMatch(/allowed the send that waited on them \(Gmail · Send email\)/);
    await flushDecisionLog(one.dataDir);
    expect(readDecisions(one.dataDir, 10)).toMatchObject([{ requestId: "r1", decision: "user-approved", source: "user", tool: "GMAIL_SEND_EMAIL" }]);

    expect(one.answer("deny"), "a second tap changes nothing").toBe(true);
    expect(one.replies[1]).toEqual({ ok: true, outcome: "allowed-once", alreadySettled: true });
    expect(one.told).toHaveLength(1);
  });

  it("keeps the answer for the turn still running, and a Deny refuses", () => {
    const running = setup(sendCard({ key: "k" }), false);
    running.answer("deny");
    expect(running.replies).toEqual([{ ok: true, outcome: "rejected" }]);
    expect(running.rows[0].card).toMatchObject({ answered: "deny" });
    expect(running.rows[0].card.outboundRequest!.parked).toEqual({ key: "k" });
    expect(running.told[0]).toMatch(/declined the send/);
  });

  it("a card whose call is gone and that never parked is closed as before", () => {
    const gone = setup(sendCard(), true);
    gone.answer("allow");
    expect(gone.replies).toEqual([{ ok: true, outcome: "unavailable" }]);
    expect(gone.rows[0].card).toMatchObject({ answered: "unavailable", dismissed: true });
    expect(gone.told).toEqual([]);
  });
});
