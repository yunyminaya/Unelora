import type { RuntimeEvent } from "../shared/runtime-events.ts";
import type { AutoVerdict } from "./auto-approve.ts";
import { DATA_DIR } from "./config.ts";
import type { ProviderAdapter } from "./contracts.ts";
import { appendDecision } from "./decision-log.ts";
import { teamVerdict, type TeamAction, type TeamVerdict } from "./team-rules.ts";

type PermissionRequest = Extract<RuntimeEvent, { type: "request.opened" }>;

const actionOf = (event: PermissionRequest, botId: string): TeamAction => ({
  botId, tool: event.tool, command: event.commandLine ?? event.command?.command, summary: event.summary,
});

/** An automatic allow a team rule says to ask about becomes no answer, so a person decides on a card. */
export function heldByTeamRule(event: PermissionRequest, botId: string, verdict: AutoVerdict): AutoVerdict {
  return verdict.approve && teamVerdict(actionOf(event, botId))?.effect === "ask" ? { approve: null, source: "team-rule" } : verdict;
}

/** Call before any automatic allow and before a card. True when a team rule blocks the action or leaves it to a person:
 * it is already denied, announced and logged, and the caller must neither allow it nor show a card. */
export function refusedByTeamRule(input: {
  event: PermissionRequest;
  requestId: string;
  bot: { id: string; name: string };
  adapter: Pick<ProviderAdapter, "respondToRequest" | "interruptTurn"> | undefined;
  say: (message: { role: "bot"; kind: "activity"; tool: { name: string; ok: boolean } }) => unknown;
  release: () => void;
}): boolean {
  const { event, requestId, bot, adapter } = input;
  const verdict = teamVerdict(actionOf(event, bot.id));
  if (!verdict || verdict.effect === "ask") return false;
  input.say({ role: "bot", kind: "activity", tool: { name: `notice: ${verdict.line}`, ok: true } });
  logRefusal({ threadId: event.threadId, requestId, botId: bot.id, botName: bot.name, tool: event.tool, summary: event.summary }, verdict);
  void (async () => {
    try {
      await adapter?.respondToRequest(event.threadId, requestId, { behavior: "deny", message: verdict.reason });
    } catch {
      if (event.turnId) await adapter?.interruptTurn(event.threadId, event.turnId).catch(() => {});
    }
    input.release();
  })().catch(() => console.error("[team-rules] Could not finish delivering a denial."));
  return true;
}

function logRefusal(row: { threadId: string; requestId?: string; botId?: string; botName?: string; tool: string; summary?: string }, verdict: TeamVerdict): void {
  appendDecision(DATA_DIR, { ...row, decision: "auto-denied", source: "team-rule", rule: verdict.rule.name });
}

/** For a runtime that runs tool calls itself: the rule that refuses this call, already logged, or null. */
export function teamRefusalForToolCall(call: { threadId: string; botId?: string; tool: string; summary?: string; input: Record<string, unknown> }): TeamVerdict | null {
  const verdict = teamVerdict({ botId: call.botId, tool: call.tool, summary: call.summary, input: call.input });
  if (!verdict || verdict.effect === "ask") return null;
  logRefusal({ threadId: call.threadId, botId: call.botId, tool: call.tool, summary: call.summary }, verdict);
  return verdict;
}

/** For a runtime that runs tool calls itself: whether a team rule makes this one ask, whatever would allow it. */
export function teamAsksForToolCall(call: { botId?: string; tool: string; summary?: string; input: Record<string, unknown> }): boolean {
  return teamVerdict({ botId: call.botId, tool: call.tool, summary: call.summary, input: call.input })?.effect === "ask";
}
