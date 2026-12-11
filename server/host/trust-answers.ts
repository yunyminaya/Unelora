import type { ServerResponse } from "node:http";

import { appendDecision } from "../decision-log.ts";
import { json } from "../harness/http.ts";
import { parkedSendAnswerText } from "../outbound-hold.ts";
import type { OutboundRequestService } from "../outbound-requests.ts";
import type { Store } from "../store.ts";

/** A proposal a person answers on a card, settled by its own service. */
interface Remembered {
  resolve(threadId: string, requestId: string, behavior: string): { ok: true; outcome: string; alreadySettled?: true } | null;
}

export interface TrustAnswerDeps {
  store: Pick<Store, "messagesFor" | "bot" | "botByThread" | "patchMessage">;
  dataDir: string;
  teamMemoryRequests: Remembered;
  outsideWrites: Remembered;
  outboundRequests: OutboundRequestService;
  /** Hands the person's answer to the turn parked on this card; false when none is parked on it yet. */
  answerCardNode(threadId: string, messageId: string, text: string): boolean;
}

/** The person's answer to a team-memory, outside-write or "Send on your behalf?" card. A send card that outlived its
 * call records the answer, and the turn parked on it hears it; an Allow lets exactly that send through once. */
export function createTrustAnswers(deps: TrustAnswerDeps) {
  const { store, teamMemoryRequests, outsideWrites, outboundRequests } = deps;
  const DATA_DIR = deps.dataDir;

  function resolveAndSendTrust(res: ServerResponse, threadId: string, requestId: string, behavior: "allow" | "deny" | "answer"): boolean {
    const remembered = teamMemoryRequests.resolve(threadId, requestId, behavior) ?? outsideWrites.resolve(threadId, requestId, behavior);
    if (remembered) {
      json(res, 200, remembered);
      return true;
    }
    const outboundCard = store.messagesFor(threadId).find(
      (message) => message.card?.requestId === requestId && message.card.outboundRequest,
    );
    if (outboundCard?.card?.outboundRequest) {
      const outboundBot = outboundCard.from?.botId ? store.bot(outboundCard.from.botId) : store.botByThread(threadId);
      const result = outboundRequests.resolve({ threadId, requestId, behavior });
      const parked = outboundCard.card.outboundRequest.parked;
      if (!result.claimed && parked && !outboundCard.card.dismissed && !outboundCard.card.expired) {
        if (outboundCard.card.answered) {
          json(res, 200, { ok: true, outcome: outboundCard.card.answered === "allow" ? "allowed-once" : "rejected", alreadySettled: true });
          return true;
        }
        const allowed = behavior === "allow";
        const answered = { ...outboundCard.card, answered: allowed ? "allow" : "deny" };
        store.patchMessage(threadId, outboundCard.id, { card: answered });
        appendDecision(DATA_DIR, {
          threadId, requestId, botId: outboundBot?.id, botName: outboundBot?.name,
          tool: outboundCard.card.tool, summary: outboundCard.card.subtitle,
          decision: allowed ? "user-approved" : "user-denied", source: "user",
        });
        if (deps.answerCardNode(threadId, outboundCard.id, parkedSendAnswerText(answered))) {
          const now = store.messagesFor(threadId).find((message) => message.id === outboundCard.id)?.card;
          if (now?.outboundRequest?.parked && !now.outboundRequest.parked.resumed) {
            store.patchMessage(threadId, outboundCard.id, { card: { ...now, outboundRequest: { ...now.outboundRequest, parked: { ...now.outboundRequest.parked, resumed: true } } } });
          }
        }
        json(res, 200, { ok: true, outcome: allowed ? "allowed-once" : "rejected" });
        return true;
      }
      if (!result.claimed) {
        if (!outboundCard.card.answered) {
          store.patchMessage(threadId, outboundCard.id, { card: { ...outboundCard.card, answered: "unavailable", dismissed: true } });
        }
        json(res, 200, { ok: true, outcome: "unavailable" });
        return true;
      }
      if (result.state === "already_settled") {
        json(res, 200, { ok: true, outcome: result.behavior === "allow" ? "allowed-once" : "rejected", alreadySettled: true });
        return true;
      }
      store.patchMessage(threadId, outboundCard.id, {
        card: { ...outboundCard.card, answered: result.state === "allowed" ? "allow" : "deny" },
      });
      appendDecision(DATA_DIR, {
        threadId, requestId, botId: outboundBot?.id, botName: outboundBot?.name,
        tool: outboundCard.card.tool, summary: outboundCard.card.subtitle,
        decision: result.state === "allowed" ? "user-approved" : "user-denied", source: "user",
      });
      json(res, 200, { ok: true, outcome: result.state === "allowed" ? "allowed-once" : "rejected" });
      return true;
    }
    return false;
  }

  return { resolveAndSendTrust };
}
