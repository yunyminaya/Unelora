import { createHash } from "node:crypto";

import { canonicalJson } from "../shared/package-format.ts";
import type { OutboundPolicy } from "../shared/outbound.ts";
import { asksEvenAtFullAccess, effectiveOutboundPolicy, isOutboundTool } from "../shared/outbound.ts";
import type { LongGoalLevel } from "../shared/long-goals.ts";
import type { Notification } from "../shared/notification.ts";
import type { OptionCardData } from "../shared/wire.ts";
import { HELD_NOTE } from "./auto-approve.ts";
import { appendDecision } from "./decision-log.ts";
import { buildNotification } from "./notify.ts";
import type { OutboundRequestService } from "./outbound-requests.ts";
import { outboundCard, type CardCall } from "./outbound-requests.ts";
import { trustedSendKey } from "./trusted-recipients.ts";
import type { BotRecord, GroupRecord, Message, Store } from "./store.ts";
import { turnWaitedOnPerson } from "./waiting-on-person.ts";

/** How long a send waits on its "Send on your behalf?" card before the bot carries on; the card itself stays open. */
export const OUTBOUND_HOLD_MS = 9 * 60_000;

export const PARKED_SEND_TEXT = "Not sent yet: the person has not answered the \"Send on your behalf?\" card. It stays open for them, so do not send this again or ask about it in chat. Carry on with the rest of the work and mention that this send is waiting on their approval. You will be told when they answer; if they allow it, make exactly this call again then and it goes out.";

/** The bot fields the hold reads. */
export type OutboundHoldBot = Pick<BotRecord, "id" | "name" | "color" | "outbound" | "avatarUrl" | "notifications" | "alwaysAllow">;

export interface OutboundHoldDeps {
  store: Pick<Store, "appendMessage" | "bot" | "messagesFor" | "patchMessage" | "roomActivities" | "setActivity" | "setTaskActivity" | "taskByThread">;
  dataDir: string;
  outboundRequests: OutboundRequestService;
  /** How long a "Send on your behalf?" card waits before it times out. */
  holdMs: number;
  connectorThread: (botId: string, threadId: string) => { group?: GroupRecord } | null;
  activeGroupTurnForBot: (botId: string, threadId?: string) => { threadId: string } | null;
  notify: (notification: Notification | null) => void;
  /** Whether a payment or delete waits on the card whatever the level and sending rule; on unless given. */
  moneyAndDeletes?: () => boolean;
}

export type OutboundHoldAnswer = { ok: true; approved: boolean } | { ok: false; text: string };

/** The rule a send goes out under without the card, or null when it waits on the card. At Full access a bot with no
 * sending rule of its own sends without asking; a stored rule is kept exactly as set. */
export function sendsWithoutAsking(rule: OutboundPolicy | undefined, fullAccess: boolean, opaque: boolean): "full-access" | "allow" | null {
  if (fullAccess && rule === undefined) return "full-access";
  // A call it cannot inspect (code run) goes out under "allow" only at Full access, as it would with no rule.
  return effectiveOutboundPolicy(rule, fullAccess).policy === "allow" && (!opaque || fullAccess) ? "allow" : null;
}

/** The standing permission a send may use: its receivers, when the person allowed exactly those on this bot. */
function standing(bot: OutboundHoldBot, calls: readonly CardCall[], opaque: boolean): string | null {
  const key = grantKey(calls, opaque);
  return key && bot.alwaysAllow?.includes(key) ? key : null;
}

/** A payment or delete among the calls, when those always ask: no level, sending rule or standing permission skips the card. */
function alwaysAsks(calls: readonly CardCall[], moneyAndDeletes: boolean): boolean {
  return moneyAndDeletes && calls.some((call) => asksEvenAtFullAccess(call.slug));
}

export const PREPARE_ONLY_REFUSAL = "Not sent: the person set this goal to prepare only. Leave it as a draft and tell them it is ready.";

function grantKey(calls: readonly CardCall[], opaque: boolean): string | null {
  return opaque || calls.some((call) => call.files?.length) ? null : trustedSendKey(calls);
}

/** The exact calls a parked card shows: the same tool, arguments and files, whatever their key order. */
export function parkedSendKey(tool: string, calls: readonly CardCall[]): string {
  return createHash("sha256").update(canonicalJson([tool, calls.map((call) => [call.slug, call.arguments ?? null, call.files ?? []])])).digest("hex");
}

/** The parked card the person allowed for exactly these calls, not yet used. */
function allowedParkedSend(messages: readonly Message[], botId: string, key: string): Message | undefined {
  return messages.find((message) => message.card?.answered === "allow" && message.card.outboundRequest?.parked?.key === key
    && !message.card.outboundRequest.parked.used && (message.from?.botId ?? botId) === botId);
}

/** What the bot hears in its next turn when the person answers a parked card. */
export function parkedSendAnswerText(card: OptionCardData): string {
  const what = card.subtitle.split("\n")[0];
  return card.answered === "allow"
    ? `Unelora: the person allowed the send that waited on them (${what}). Make exactly that call again now, with the same arguments, once; it goes out without another card.\n\nThe card showed:\n${card.subtitle}`
    : `Unelora: the person declined the send that waited on them (${what}), so it was not sent. Do not retry it; ask them what they would like instead.`;
}

/** A parked turn hears once how the person answered its parked send card. Null when the message is no answered parked send. */
export function resumeParkedSend(store: Pick<Store, "patchMessage">, threadId: string, message: Message, answer: (text: string) => boolean): boolean | null {
  const card = message.card;
  const parked = card?.outboundRequest?.parked;
  if (!card || !parked || parked.resumed || (card.answered !== "allow" && card.answered !== "deny")) return null;
  if (!answer(parkedSendAnswerText(card))) return false;
  store.patchMessage(threadId, message.id, { card: { ...card, outboundRequest: { ...card.outboundRequest!, parked: { ...parked, resumed: true } } } });
  return true;
}

export interface OutboundHold {
  /** A send goes out without asking (Full access with no rule of its own, or "allow") or waits on the "Send on your behalf?" card;
   * a payment or delete always waits on it. `fullAccess`: the turn runs at Full access. */
  hold(input: { bot: OutboundHoldBot; threadId: string; tool: string; calls: CardCall[]; opaque: boolean; fullAccess: boolean; level?: LongGoalLevel | null; active: () => boolean }): Promise<OutboundHoldAnswer>;
  /** At dispatch time, against the bot as it is now: a send that needs no card is recorded; otherwise the hold must have been approved. Throws the refusal text. */
  beforeDispatch(input: { bot: OutboundHoldBot; threadId: string; tool: string; calls: CardCall[]; opaque: boolean; fullAccess: boolean; level?: LongGoalLevel | null; approved: boolean }): void;
}

export function createOutboundHold(deps: OutboundHoldDeps): OutboundHold {
  const { store, outboundRequests, connectorThread, activeGroupTurnForBot, notify } = deps;
  const DATA_DIR = deps.dataDir;
  const { holdMs } = deps;
  const moneyAndDeletes = deps.moneyAndDeletes ?? (() => true);

  return {
    async hold({ bot: currentSender, threadId, tool: outboundTool, calls: outboundCalls, opaque, fullAccess, level = null, active }) {
      const refuseOutbound = (text: string): OutboundHoldAnswer => ({ ok: false, text });
      if (level === "prepare") return refuseOutbound(PREPARE_ONLY_REFUSAL);
      const asks = alwaysAsks(outboundCalls, moneyAndDeletes());
      if (level === "ask" || asks || (!sendsWithoutAsking(currentSender.outbound, fullAccess, opaque) && !standing(currentSender, outboundCalls, opaque))) {
        const sendKey = parkedSendKey(outboundTool, outboundCalls);
        const allowed = allowedParkedSend(store.messagesFor(threadId), currentSender.id, sendKey);
        if (allowed?.card?.outboundRequest?.parked) {
          const { outboundRequest } = allowed.card;
          store.patchMessage(threadId, allowed.id, { card: { ...allowed.card, outboundRequest: { ...outboundRequest, parked: { ...outboundRequest.parked!, used: true, resumed: true } } } });
          return { ok: true, approved: true };
        }
        const allowKey = asks ? null : grantKey(outboundCalls, opaque);
        const sends = outboundCalls.some((call) => isOutboundTool(call.slug));
        const { app, calls, summary } = outboundCard(outboundCalls);
        const owner = connectorThread(currentSender.id, threadId);
        const held = outboundRequests.open({ botId: currentSender.id, threadId, tool: outboundTool, timeoutMs: holdMs });
        const card = store.appendMessage(threadId, {
          role: "bot",
          kind: "options",
          ...(owner?.group ? { from: { botId: currentSender.id, name: currentSender.name, color: currentSender.color } } : {}),
          card: {
            title: "Send on your behalf?",
            subtitle: summary,
            options: ["Allow", "Deny"],
            requestId: held.requestId,
            tool: outboundTool,
            ...(allowKey && level !== "ask" ? { allowKey } : {}),
            ...(sends ? { held: HELD_NOTE["approval.held.outbound"], heldCode: "approval.held.outbound" as const } : {}),
            outboundRequest: { tool: outboundTool, app, calls },
          },
        });
        appendDecision(DATA_DIR, {
          threadId, requestId: held.requestId, botId: currentSender.id, botName: currentSender.name,
          tool: outboundTool, summary, decision: "card-shown", source: "outbound",
        });
        if (owner?.group) {
          if (activeGroupTurnForBot(currentSender.id, threadId)?.threadId === threadId) store.setActivity(currentSender.id, "waiting-on-you", threadId);
        } else if (store.taskByThread(currentSender.id, threadId)?.busy) {
          store.setTaskActivity(currentSender.id, threadId, "waiting-on-you");
        }
        notify(buildNotification("approval", currentSender, threadId, summary, { avatarUrl: currentSender.avatarUrl }));
        const answer = await held.answer;
        outboundRequests.forget(held.requestId);
        if (active()) {
          if (owner?.group) {
            if (activeGroupTurnForBot(currentSender.id, threadId)?.threadId === threadId && turnWaitedOnPerson(store.roomActivities.of(currentSender.id, threadId))) store.setActivity(currentSender.id, "working", threadId);
          } else if (turnWaitedOnPerson(store.taskByThread(currentSender.id, threadId))) {
            store.setTaskActivity(currentSender.id, threadId, "working");
          }
        }
        if (answer === "timeout") {
          const stale = store.messagesFor(threadId).find((message) => message.id === card.id);
          if (stale?.card?.outboundRequest && !stale.card.answered && !stale.card.dismissed) {
            if (active()) {
              store.patchMessage(threadId, stale.id, { card: { ...stale.card, outboundRequest: { ...stale.card.outboundRequest, parked: { key: sendKey } } } });
              return refuseOutbound(PARKED_SEND_TEXT);
            }
            store.patchMessage(threadId, stale.id, { card: { ...stale.card, answered: "unavailable", dismissed: true } });
          }
          return refuseOutbound("Unelora did not send this: the turn ended before anybody answered the approval. Ask the user before trying again.");
        }
        if (answer !== "allow") {
          return refuseOutbound("Unelora did not send this: the user declined. Do not retry it; ask the user what they would like instead.");
        }
        return { ok: true, approved: true };
      }
      return { ok: true, approved: false };
    },
    beforeDispatch({ bot: fresh, threadId, tool: outboundTool, calls, opaque, fullAccess, level = null, approved }) {
      if (level === "prepare") throw new Error(PREPARE_ONLY_REFUSAL);
      const rule = level === "ask" || alwaysAsks(calls, moneyAndDeletes()) ? null : sendsWithoutAsking(fresh.outbound, fullAccess, opaque) ?? standing(fresh, calls, opaque);
      if (rule) {
        appendDecision(DATA_DIR, { threadId, botId: fresh.id, botName: fresh.name, tool: outboundTool, decision: "auto-approved", source: "outbound", rule });
      } else if (!approved) {
        throw new Error("The outbound policy changed. Ask for approval again before sending.");
      }
    },
  };
}
