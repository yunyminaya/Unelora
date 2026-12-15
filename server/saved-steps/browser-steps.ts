import { randomUUID } from "node:crypto";
import { allowsTool } from "../../shared/tool-scope.ts";
import type { RuntimeEvent, SendTurnInput } from "../contracts.ts";
import type { Message } from "../store.ts";
import { handoverNote, runBrowserSteps, toolsOf, turnBrowserCaller, type BrowserCaller } from "./browser-replay.ts";
import { browserStepSchema, buildBrowserSteps, fitsRequest, MAX_BROWSER_STEPS, onlyLooks, type BrowserRecipe, type BrowserStep } from "./browser-rules.ts";
import type { GuidedReplay, ReplayRequest } from "./dispatch.ts";
import { ComputerJournal, type JournalScope } from "./journal.ts";
import type { JournalEntry } from "./driver-wire.ts";
import { exactRequest, requestKey } from "./key.ts";
import { personTextRequest } from "./rules.ts";
import { SavedFile } from "./store.ts";
import { z } from "zod";

const recipeSchema = z.object({
  id: z.string().min(1), key: z.string().min(1), request: z.string(),
  steps: z.array(browserStepSchema).min(1).max(MAX_BROWSER_STEPS),
  createdAt: z.number().finite(), lastUsedAt: z.number().finite(),
}).refine((recipe) => fitsRequest(recipe, recipe.request));

const REMEMBERED_TURNS = 256;
const TEXT_CHARS = 64_000;

interface BrowserEntry extends JournalEntry { text: string }
interface Turn { approvalMode: SendTurnInput["approvalMode"]; toolScope: unknown }

export interface BrowserStepsDeps {
  enabled(): boolean;
  publish(event: RuntimeEvent): void;
  folder(botId: string): string;
  now?: () => number;
  caller?: (input: SendTurnInput) => BrowserCaller | null;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

function remember<V>(map: Map<string, V>, key: string, value: V): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > REMEMBERED_TURNS) map.delete(map.keys().next().value!);
}

/** Saves what a request did in the bot's browser and repeats it before the AI starts, which then answers from the page. */
export class BrowserSteps {
  readonly recipes: SavedFile<BrowserRecipe>;
  private readonly journal = new ComputerJournal<BrowserEntry>();
  private readonly turns = new Map<string, Turn>();
  private readonly repeated = new Map<string, { turnId: string; recipeId: string }>();
  private readonly deps: BrowserStepsDeps;

  constructor(deps: BrowserStepsDeps) {
    this.deps = deps;
    this.recipes = new SavedFile<BrowserRecipe>({
      file: "saved-browser-steps.json",
      parse: (raw) => recipeSchema.safeParse(raw).data ?? null,
    }, deps);
  }

  plan(request: ReplayRequest | null, input: SendTurnInput): GuidedReplay | undefined {
    const { threadId } = input;
    this.turns.delete(threadId);
    this.repeated.delete(threadId);
    if (!request || !this.deps.enabled() || !input.integrations?.browser || !personTextRequest(request.message) || request.turnText !== request.message.text) return undefined;
    const turn: Turn = { approvalMode: input.approvalMode, toolScope: input.toolScope };
    remember(this.turns, threadId, turn);
    const recipe = this.recipes.find(request.botId, requestKey(request.turnText));
    const caller = recipe && fitsRequest(recipe, request.turnText) && mayRepeat(turn, recipe.steps)
      ? (this.deps.caller ?? ((from) => turnBrowserCaller(from.integrations?.browser)))(input) : null;
    if (!recipe || !caller) return undefined;
    return {
      run: async (replay, signal) => {
        remember(this.repeated, threadId, { turnId: replay.turnId, recipeId: recipe.id });
        const outcome = await runBrowserSteps(recipe, replay, { caller, publish: this.deps.publish, signal });
        if (outcome.kind === "stopped") return outcome;
        if (outcome.kind === "failed") {
          this.repeated.delete(threadId);
          if (!outcome.busy) this.forget(request.botId, recipe.id);
        }
        return { kind: "handover", note: handoverNote(recipe.steps, outcome) };
      },
    };
  }

  record(scope: JournalScope, params: unknown, result: unknown): void {
    if (!this.turns.has(scope.threadId)) return;
    const { name, arguments: args } = (params ?? {}) as { name?: unknown; arguments?: unknown };
    if (typeof name !== "string") return;
    const { isError, content } = (result ?? {}) as { isError?: unknown; content?: unknown };
    const text = (Array.isArray(content) ? content as Array<{ text?: unknown }> : [])
      .map((part) => (typeof part.text === "string" ? part.text : "")).join("\n").slice(0, TEXT_CHARS);
    this.journal.gateChecked(scope);
    this.journal.record(scope, { tool: name, arguments: args && typeof args === "object" ? args as Record<string, unknown> : {}, result: { isError: isError === true }, text });
  }

  taint(scope: Pick<JournalScope, "threadId" | "generation">): void {
    this.journal.taint(scope);
  }

  ended(threadId: string, generations: ReadonlySet<string>): void {
    this.journal.take(threadId, generations);
  }

  /** The steps the AI's finished request leaves for next time, or that this one repeated. */
  settled({ botId, threadId, generations, request, reply, saves }: {
    botId: string; threadId: string; generations: ReadonlySet<string>; request: Message; reply: Message; saves: boolean;
  }): { recipeId: string; learned?: true; replayed?: true; browser: true } | undefined {
    const taken = this.journal.take(threadId, generations);
    const turn = this.turns.get(threadId);
    const repeated = this.repeated.get(threadId);
    if (repeated && repeated.turnId === reply.turnId) {
      this.recipes.touch(botId, repeated.recipeId);
      return { recipeId: repeated.recipeId, replayed: true, browser: true };
    }
    if (!saves || !turn || !taken?.calls.length || !taken.complete || taken.tainted || !this.deps.enabled() || !personTextRequest(request)) return undefined;
    const text = request.text ?? "";
    const steps = buildBrowserSteps(text, taken.calls.map(({ tool, arguments: args, result, text: answered }) => ({ tool, arguments: args, isError: result.isError, text: answered })));
    if (!steps.length || !mayRepeat(turn, steps)) return undefined;
    const now = (this.deps.now ?? Date.now)();
    const recipe: BrowserRecipe = { id: randomUUID(), key: requestKey(text), request: exactRequest(text), steps, createdAt: now, lastUsedAt: now };
    if (!recipeSchema.safeParse(recipe).success) return undefined;
    this.recipes.save(botId, recipe);
    return { recipeId: recipe.id, learned: true, browser: true };
  }

  private forget(botId: string, recipeId: string): void {
    try {
      this.recipes.forget(botId, recipeId);
    } catch (error) {
      console.warn(`saved browser steps ${recipeId} for ${botId} not forgotten: ${errorText(error)}`);
    }
  }
}

/** Below Full access a person or the engine's reviewer judges each action, so only steps that look may run without them. */
function mayRepeat({ approvalMode, toolScope }: Turn, steps: readonly BrowserStep[]): boolean {
  return (approvalMode === "full" || (approvalMode === "auto" && onlyLooks(steps)))
    && toolsOf(steps).every((name) => allowsTool(toolScope as Parameters<typeof allowsTool>[0], { kind: "mcp", server: "browser", name }));
}
