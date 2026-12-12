// Of what was said on a call, holds only the bot's own spoken lines; the person's words are the requests already in the chat.
// steer-queue.ts imports this at runtime, so it stays light: store and title machinery arrive as injected deps.
import { liveCallRowText } from "../shared/live-call.ts";
import type { LiveCallRecord, LiveSpokenLine } from "../shared/wire.ts";
import type { Message } from "./store.ts";

export function spokenLineFields(
  via: "api" | "call" | undefined,
  callId: string | undefined,
): { via?: "call"; callId?: string } {
  if (via !== "call") return {};
  return callId ? { via, callId } : { via };
}

export interface LiveCallRecordDeps {
  chatExists(botId: string, threadId: string): boolean;
  appendMessage(threadId: string, message: Omit<Message, "id" | "at">): Message;
  /** With both, the row the voice's words were written into while the call was on becomes the call's record. */
  messagesFor?(threadId: string): readonly Message[];
  patchMessage?(threadId: string, messageId: string, patch: Partial<Message>): Message | null;
}

const liveRow = (deps: LiveCallRecordDeps, threadId: string, callId: string): Message | undefined =>
  deps.messagesFor?.(threadId).findLast((message) => message.kind === "call" && message.callLive?.callId === callId);

export function recordLiveCall(
  deps: LiveCallRecordDeps,
  input: { threadId: string; botName: string; record: LiveCallRecord },
): Message | null {
  const { threadId, botName, record } = input;
  if (!deps.chatExists(record.botId, threadId)) return null;
  const text = liveCallRowText(botName, record.seconds);
  const live = liveRow(deps, threadId, record.callId);
  if (live && deps.patchMessage) {
    const settled = deps.patchMessage(threadId, live.id, { text, call: record, callLive: undefined });
    if (settled) return settled;
  }
  return deps.appendMessage(threadId, { role: "bot", kind: "call", text, call: record });
}

/** The voice's words so far, written into the chat while the call is on: one call row, its lines growing. Like the
 * record, the row is for people and never the bot's context. */
export function writeSpokenSoFar(
  deps: LiveCallRecordDeps,
  input: { threadId: string; botId: string; callId: string; spoken: LiveSpokenLine[] },
): Message | null {
  const { threadId, botId, callId, spoken } = input;
  if (!spoken.length || !deps.chatExists(botId, threadId)) return null;
  const text = spoken.map((line) => line.text.trim()).filter(Boolean).join("\n");
  const live = liveRow(deps, threadId, callId);
  if (live) return deps.patchMessage?.(threadId, live.id, { text, callLive: { callId, spoken } }) ?? null;
  return deps.appendMessage(threadId, { role: "bot", kind: "call", text, callLive: { callId, spoken } });
}

export interface LiveCallTitleDeps {
  messagesFor(threadId: string): readonly Message[];
  patchMessage(threadId: string, messageId: string, patch: Partial<Message>): Message | null;
  excerpt(messages: readonly Message[], callId: string): string;
  title(botId: string, threadId: string, excerpt: string): Promise<string | null> | null;
  scrub(text: string): string;
}

/** `store.patchMessage` does not scrub what the engine wrote, so the title is scrubbed here too. */
export async function titleLiveCall(deps: LiveCallTitleDeps, input: { threadId: string; row: Message }): Promise<void> {
  const record = input.row.call;
  if (!record || record.endReason === "shutdown") return;
  try {
    const excerpt = deps.excerpt(deps.messagesFor(input.threadId), record.callId);
    if (!excerpt) return;
    const title = await deps.title(record.botId, input.threadId, excerpt);
    if (!title) return;
    const current = deps.messagesFor(input.threadId).find((message) => message.id === input.row.id);
    if (!current?.call) return;
    deps.patchMessage(input.threadId, input.row.id, { call: { ...current.call, title: deps.scrub(title) } });
  } catch {
  }
}
