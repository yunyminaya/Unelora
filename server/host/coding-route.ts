// Code work for a bot on a chat engine. A model reached straight through its API (OpenRouter, Ollama, Groq and the
// like) gets screen and file tools but no terminal, no precise edits and no code search. Pi, Codex and Claude are
// coding engines and can run many of those same models: a local server's through their local-model ids
// (local-inject.ts), a provider's through Pi's `provider/model` ids. start_thread's for_code asks for that: the job
// opens on yourself, on a coding engine that runs the same model, with the same approvals and the same box as any
// thread of yours. The bot's own engine and model never change.
import type { ModelSelection } from "../../shared/wire.ts";
import { OpenAICompatDriver } from "../drivers/openai-compat.ts";
import { isOpenRouterOrigin } from "../drivers/openrouter-free.ts";
import { key, localServer, routedTo } from "../local-models-once.ts";

/** Engines whose turns run on the shared chat runtime: screen and file tools, no terminal of their own. */
export const CHAT_ENGINE_KINDS: ReadonlySet<string> = new Set(["openai-compat", "cerebras", "greenference", "grok", "groq", "meta", "minimax", "mistral", "modelgo"]);

/** Coding engines that run another engine's model, in the order tried: Pi first, being made for any provider's key. */
const CODING_KINDS = ["piAgent", "codex", "claudeAgent"] as const;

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
  const sameModel = (id: string) => wanted ? routedTo(id) === wanted : id === named;
  for (const kind of CODING_KINDS) {
    // Pi alone files a provider's models under its own name; Codex and Claude run only a local server's.
    if (home && "provider" in home && kind !== "piAgent") continue;
    for (const coding of input.engines.filter((candidate) => candidate.driverKind === kind)) {
      const option = coding.models.options.find((candidate) => sameModel(candidate.id));
      if (!option) continue;
      const selection = { instanceId: coding.instanceId, model: option.id };
      if (!input.refusal(selection)) return { selection };
    }
  }
  return {
    none: `No coding engine here runs ${current.model}. Pi runs it once it is set up with the same ${home && "provider" in home ? `${home.provider} key` : "server"}`
      + `${home && "local" in home ? ", and so can Codex or Claude" : ""}. Tell the person, or pick a coding model from list_models for this job.`,
  };
}
