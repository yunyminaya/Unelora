// Code work for a bot on a chat engine. A model reached straight through its API (OpenRouter, Ollama, Groq and the
// like) gets screen and file tools but no terminal, no precise edits and no code search. Coding engines can run many
// of those same models: Pi, Codex and Claude a local server's through their local-model ids (local-inject.ts), Pi and
// OpenCode a provider's through their `provider/model` ids, and an engine such as Gemini CLI its own maker's models. start_thread's for_code asks for that: the job
// opens on yourself, on a coding engine that runs the same model, with the same approvals and the same box as any
// thread of yours. The bot's own engine and model never change.
import type { ModelSelection } from "../../shared/wire.ts";
import { OpenAICompatDriver } from "../drivers/openai-compat.ts";
import { isOpenRouterOrigin } from "../drivers/openrouter-free.ts";
import { key, localServer, routedTo } from "../local-models-once.ts";

/** Engines whose turns run on the shared chat runtime: screen and file tools, no terminal of their own. */
export const CHAT_ENGINE_KINDS: ReadonlySet<string> = new Set(["openai-compat", "cerebras", "greenference", "grok", "groq", "meta", "minimax", "mistral", "modelgo"]);

/** Coding engines that may run another engine's model, in the order tried: Pi and OpenCode first, being made for any
 * provider's key; then Codex and Claude; then the engines tied to one maker's models. Each runs on its own sign-in. */
const CODING_KINDS = ["piAgent", "opencodeGo", "codex", "claudeAgent", "geminiAgent", "qwenAgent", "kimiAgent", "deepseekAgent", "grokAgent", "mistralVibeAgent", "cursorAgent"] as const;
/** Engines that file a provider's models as `provider/model`. */
const PROVIDER_ID_KINDS: ReadonlySet<string> = new Set(["piAgent", "opencodeGo"]);
/** Engines that run a local server's models (local-inject.ts). */
const LOCAL_KINDS: ReadonlySet<string> = new Set(["piAgent", "codex", "claudeAgent"]);

/** The provider name Pi files a chat engine's models under, for the engines Pi also serves. */
const PI_PROVIDER: Readonly<Record<string, string>> = { cerebras: "cerebras", grok: "xai", groq: "groq", minimax: "minimax", mistral: "mistral" };

export interface CodingEngine {
  instanceId: string;
  driverKind: string;
  models: { options: ReadonlyArray<{ id: string }> };
}

/** Where a chat engine's model lives: a server on this computer, or a provider Pi knows by name. */
export function modelHome(driverKind: string, config: unknown): { local: string } | { provider: string } | null {
  if (driverKind !== "openai-compat") return PI_PROVIDER[driverKind] ? { provider: PI_PROVIDER[driverKind] } : null;
  let url: string;
  try {
    url = OpenAICompatDriver.decodeConfig(config).url;
  } catch {
    return null;
  }
  const server = localServer(url);
  if (server) return { local: server };
  return isOpenRouterOrigin(url) ? { provider: "openrouter" } : null;
}

export type CodingRoute =
  /** The current engine has a terminal already: the job runs on the bot's own model. */
  | null
  | { selection: ModelSelection }
  | { none: string };

/** The selection a code job runs on: the same model on the first coding engine here that runs it and may open it. */
export function codingRoute(input: {
  current: ModelSelection;
  engines: readonly CodingEngine[];
  /** The saved settings of an engine, by instance id. */
  config(instanceId: string): unknown;
  /** start_thread's own check; a selection it refuses is passed over. */
  refusal(selection: ModelSelection): string | null;
}): CodingRoute {
  const { current } = input;
  const engine = input.engines.find((candidate) => candidate.instanceId === current.instanceId);
  if (!engine || !CHAT_ENGINE_KINDS.has(engine.driverKind)) return null;
  const home = modelHome(engine.driverKind, input.config(engine.instanceId));
  const wanted = home && "local" in home ? key(home.local, current.model) : null;
  const named = home && "provider" in home ? `${home.provider}/${current.model}` : null;
  // A local model goes to an engine that runs local servers; a provider's goes by its `provider/model` id to Pi or
  // OpenCode, or by the very same model id to an engine that offers it (Gemini for a Gemini model, and so on).
  const sameModel = (kind: string, id: string) => wanted ? LOCAL_KINDS.has(kind) && routedTo(id) === wanted
    : named !== null && (PROVIDER_ID_KINDS.has(kind) ? id === named : id === current.model);
  for (const kind of CODING_KINDS) {
    for (const coding of input.engines.filter((candidate) => candidate.driverKind === kind)) {
      const option = coding.models.options.find((candidate) => sameModel(kind, candidate.id));
      if (!option) continue;
      const selection = { instanceId: coding.instanceId, model: option.id };
      if (!input.refusal(selection)) return { selection };
    }
  }
  return {
    none: `No coding engine here runs ${current.model}. Pi or OpenCode runs it once set up with the same ${home && "provider" in home ? `${home.provider} key` : "server"}`
      + `${home && "local" in home ? ", and so can Codex or Claude" : ""}. Tell the person, or pick a coding model from list_models for this job.`,
  };
}
