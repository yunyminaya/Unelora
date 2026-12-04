// Bring-your-own agent over AG-UI (https://docs.ag-ui.com): any agent served at an HTTP endpoint that takes a
// RunAgentInput and answers with a server-sent event stream, from one config entry:
//   { "instances": { "my-agent": {
//       "driver": "agui",
//       "displayName": "My Agent",
//       "config": { "url": "https://agent.example.com/agui" } } } }
// A bearer token, when the endpoint wants one, comes from AGUI_TOKEN in the instance's environment.
// Security invariant: the remote agent runs its own tools on its own side; nothing it streams runs on this computer.
import { z } from "zod";
import type { ProviderDriver, ProviderInstance, RuntimeEvent, RuntimeEventListener, SendTurnInput } from "../contracts.ts";
import { newEventId, newId } from "../contracts.ts";

const CONFIGURE_HINT =
  'an AG-UI agent needs its endpoint — add "config": { "url": "https://<your-agent>/agui" } to this instance in config.json';
const MODEL = "agent-default";
const MAX_MESSAGES = 200;
const MAX_LINE_BYTES = 4 * 1024 * 1024;
const TOOL_PREVIEW_CHARS = 2_000;
const TURN_TIMEOUT_MS = 30 * 60_000;

const configSchema = z.object({ url: z.string().trim().min(1, CONFIGURE_HINT) });
export type AguiConfig = z.output<typeof configSchema>;

function decodeConfig(raw: unknown): AguiConfig {
  const config = configSchema.parse(raw ?? {});
  let url: URL;
  try { url = new URL(config.url); } catch { throw new Error(CONFIGURE_HINT); }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    throw new Error("An AG-UI agent needs HTTPS, except on this computer (localhost).");
  }
  if (url.username || url.password) throw new Error("Put the AG-UI token in AGUI_TOKEN, not in the URL.");
  return { url: url.toString() };
}

/** One message in AG-UI's own shape. */
export interface AguiMessage { id: string; role: "system" | "user" | "assistant"; content: string }

const eventSchema = z.object({ type: z.string() }).passthrough();
type AguiEvent = z.output<typeof eventSchema>;
const str = (value: unknown) => (typeof value === "string" ? value : "");

/** Reads `data:` payloads from a server-sent event stream, one parsed JSON object per event. */
export async function* readSse(body: ReadableStream<Uint8Array>): AsyncGenerator<AguiEvent> {
  const decoder = new TextDecoder();
  let buffer = "";
  let data: string[] = [];
  const flush = function* () {
    if (!data.length) return;
    const joined = data.join("\n");
    data = [];
    let parsed: unknown;
    try { parsed = JSON.parse(joined); } catch { return; }
    const event = eventSchema.safeParse(parsed);
    if (event.success) yield event.data;
  };
  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      if (buffer.length > MAX_LINE_BYTES && !buffer.includes("\n")) throw new Error("The AG-UI agent sent a line that is too long.");
      let newline: number;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, "");
        buffer = buffer.slice(newline + 1);
        if (line === "") yield* flush();
        else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
      }
      if (done) break;
    }
    if (buffer.startsWith("data:")) data.push(buffer.slice(5).replace(/^ /, ""));
    yield* flush();
  } finally {
    reader.releaseLock();
  }
}

export const AguiDriver: ProviderDriver<AguiConfig> = {
  driverKind: "agui",
  metadata: { displayName: "Custom (AG-UI)", supportsMultipleInstances: true, access: "custom" },
  models: { default: MODEL, options: [{ id: MODEL, label: "Agent default", custom: true }] },
  decodeConfig,
  defaultConfig: () => { throw new Error(CONFIGURE_HINT); },
  async create(input): Promise<ProviderInstance> {
    const { url } = decodeConfig(input.config);
    const token = (input.environment.AGUI_TOKEN ?? "").trim();
    const provider = "agui";
    const listeners = new Set<RuntimeEventListener>();
    const running = new Map<string, { turnId: string; abort: AbortController }>();
    const emit = (threadId: string, turnId: string | undefined, event: Record<string, unknown>) => {
      const full = { eventId: newEventId(), provider, providerInstanceId: input.instanceId, threadId, turnId,
        createdAt: new Date().toISOString(), ...event } as RuntimeEvent;
      for (const listener of Array.from(listeners)) listener(full);
    };

    const runTurn = async (turn: SendTurnInput, turnId: string, abort: AbortController) => {
      const { threadId } = turn;
      const history = turn.transcript ?? [];
      const messages: AguiMessage[] = [
        ...(turn.system ? [{ id: `${threadId}-system`, role: "system" as const, content: turn.system }] : []),
        ...history.slice(-MAX_MESSAGES).map((entry, index) => ({ id: `${threadId}-${index}`, role: entry.role, content: entry.text })),
        { id: newId(), role: "user" as const, content: turn.text },
      ];
      emit(threadId, turnId, { type: "session.started", sessionId: null, model: MODEL });
      emit(threadId, turnId, { type: "turn.started" });
      const texts = new Map<string, string>();
      const tools = new Map<string, { name: string; args: string }>();
      try {
        const response = await fetch(url, {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.any([abort.signal, AbortSignal.timeout(TURN_TIMEOUT_MS)]),
          headers: { "content-type": "application/json", accept: "text/event-stream", ...(token ? { authorization: `Bearer ${token}` } : {}) },
          body: JSON.stringify({ threadId, runId: turnId, state: {}, messages, tools: [], context: [], forwardedProps: {} }),
        });
        if (!response.ok || !response.body) throw new Error(`The AG-UI agent answered HTTP ${response.status}.`);
        let finished = false;
        for await (const event of readSse(response.body)) {
          switch (event.type) {
            case "TEXT_MESSAGE_START": texts.set(str(event.messageId), ""); break;
            case "TEXT_MESSAGE_CONTENT":
            case "TEXT_MESSAGE_CHUNK": {
              const delta = str(event.delta);
              if (!delta) break;
              const id = str(event.messageId);
              texts.set(id, (texts.get(id) ?? "") + delta);
              emit(threadId, turnId, { type: "content.delta", streamKind: "assistant_text", delta });
              break;
            }
            case "TEXT_MESSAGE_END": {
              const id = str(event.messageId);
              const text = texts.get(id) ?? "";
              texts.delete(id);
              if (text) { emit(threadId, turnId, { type: "item.completed", itemId: id || undefined, itemType: "assistant_text", text }); }
              break;
            }
            case "THINKING_TEXT_MESSAGE_CONTENT":
            case "REASONING_MESSAGE_CONTENT": {
              const delta = str(event.delta);
              if (delta) emit(threadId, turnId, { type: "content.delta", streamKind: "reasoning_text", delta });
              break;
            }
            case "TOOL_CALL_START": {
              const id = str(event.toolCallId);
              const name = str(event.toolCallName) || "tool";
              tools.set(id, { name, args: "" });
              emit(threadId, turnId, { type: "item.started", itemId: id || undefined, itemType: "tool", title: name });
              break;
            }
            case "TOOL_CALL_ARGS": {
              const tool = tools.get(str(event.toolCallId));
              if (tool && tool.args.length < TOOL_PREVIEW_CHARS) tool.args += str(event.delta);
              break;
            }
            case "TOOL_CALL_RESULT": {
              const id = str(event.toolCallId);
              tools.delete(id);
              emit(threadId, turnId, { type: "item.completed", itemId: id || undefined, itemType: "tool", ok: true, output: str(event.content).slice(0, TOOL_PREVIEW_CHARS) });
              break;
            }
            case "RUN_ERROR": throw new Error(str(event.message) || "The AG-UI agent reported an error.");
            case "RUN_FINISHED": finished = true; break;
          }
          if (finished) break;
        }
        for (const [id, text] of texts) {
          if (text) { emit(threadId, turnId, { type: "item.completed", itemId: id || undefined, itemType: "assistant_text", text }); }
        }
        for (const id of tools.keys()) emit(threadId, turnId, { type: "item.completed", itemId: id || undefined, itemType: "tool", ok: true });
        emit(threadId, turnId, { type: "turn.completed", ok: true, stopReason: finished ? "end_turn" : null });
      } catch (error) {
        const stopped = abort.signal.aborted;
        if (!stopped) emit(threadId, turnId, { type: "runtime.error", message: error instanceof Error ? error.message : String(error), terminal: true });
        emit(threadId, turnId, { type: "turn.completed", ok: false, stopReason: stopped ? "interrupted" : "error" });
      } finally {
        if (running.get(threadId)?.turnId === turnId) running.delete(threadId);
      }
    };

    return {
      instanceId: input.instanceId,
      driverKind: provider,
      displayName: input.displayName,
      enabled: input.enabled,
      models: AguiDriver.models,
      snapshot: async () => ({ state: "available", authenticated: true, version: null }),
      adapter: {
        provider,
        capabilities: { sessionModelSwitch: "unsupported" },
        async sendTurn(turn) {
          running.get(turn.threadId)?.abort.abort();
          const turnId = newId();
          const abort = new AbortController();
          running.set(turn.threadId, { turnId, abort });
          void runTurn(turn, turnId, abort);
          return { turnId };
        },
        async interruptTurn(threadId, turnId) {
          const turn = running.get(threadId);
          if (turn && (!turnId || turn.turnId === turnId)) turn.abort.abort();
        },
        respondToRequest: async () => "unavailable" as const,
        hasSession: (threadId) => running.has(threadId),
        async stopAll() { for (const turn of running.values()) turn.abort.abort(); },
        onEvent(listener) { listeners.add(listener); return () => listeners.delete(listener); },
      },
      async dispose() {
        for (const turn of running.values()) turn.abort.abort();
        listeners.clear();
      },
    };
  },
};
