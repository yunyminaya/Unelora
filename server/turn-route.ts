import type { ModelCatalog, ModelSelection } from "./contracts.ts";
import { isConversational, type ReplyStyle } from "../shared/reply-style.ts";
import { offeredEffortLevels, type EffortLevel } from "../shared/wire.ts";
import { assertModelVariantSupported } from "./member-turn.ts";

export type TurnTier = "simple" | "complex" | "hard";

export interface TurnSignals {
  text: string;
  /** Images or files sent with the message. */
  attachments: number;
  /** The previous bot turn used tools (activity rows after the last ask). */
  priorTurnUsedTools: boolean;
}

const ACTION = /\b(build|fix|debug|implement|refactor|write|create|generate|deploy|install|run|test|search|find|look up|browse|open|edit|change|update|delete|remove|rename|move|migrate|analy[sz]e|review|compare|research|summari[sz]e|translate|draft|send|email|schedule|book|download|upload|scrape|clone|commit|push|merge|plan|design|calculate|convert)\b/i;
const ACTION_ES = /(?<!\p{L})(arregl[ae]|corrig[ea]|cre[ae]|haz|hacer|escrib[ea]|busc[ae]|encuentr[ae]|abr[ea]|edit[ae]|cambi[ae]|actualiz[ae]|borr[ae]|elimin[ae]|instal[ae]|ejecut[ae]|prueb[ae]|revis[ae]|compar[ae]|investig[ae]|resum[ea]|traduc[ea]|redact[ae]|env[ií]a|mand[ae]|program[ae]|agend[ae]|descarg[ae]|sub[ea]|plane[ae]|diseñ[ae]|calcul[ae]|conviert[ea]|analiz[ae]|despliega|public[ae])(?!\p{L})/iu;
/** Verb with its ending and attached pronouns, read without accents: "publícalo", "mándale", "llámala". */
const ORDER_ES = /(?<!\p{L})(?:(?:arregl|cre|borr|busc|busqu|edit|cambi|actuali[zc]|elimin|instal|ejecut|prueb|prob|revis|compar|investigu?|redact|envi|mand|program|agend|descargu?|planifi(?:c|qu)|disen|calcul|anali[zc]|publi(?:c|qu)|llam|compr|reserv|pagu?|cobr|contest|verifi(?:c|qu)|cancel|termin|complet|mejor|prepar|agregu?|guard|mont|configur|conect|averigu|encargu?|gestion|contrat|negoci|avis|recuerd|quit|cierr|empiez|comienz|muestr|encuentr|apagu?)(?:a|e|ar|en)|(?:corr[ei]g|escrib|resum|traduc|sub|abr|convi?ert|respond|vend|recog|consi?[ge]u|hac|pon|dec)(?:e|a|er|ir)|(?:tra|le)(?:e|er)|traduzca|haz|pon|di|despliega)(?:me|te|se|nos|les?)?(?:l[oa]s?)?(?!\p{L})/u;
/** Verbs that are an order only with their pronoun: "pásame" is one, "¿qué pasa?" is not. */
const ORDER_FOR_ME_ES = /(?<!\p{L})(?:pas|ayud|sac|d)(?:a|ar)(?:(?:me|nos|les?)(?:l[oa]s?)?|l[oa]s?)(?!\p{L})/u;
const HARD = /(?<!\p{L})(plan(ear|ifica|ning)?|design|diseñ\p{L}*|architect\p{L}*|arquitectura|debug\p{L}*|depur\p{L}*|refactor\p{L}*|research|investig\p{L}*|analy[sz]\p{L}*|anali[sz]\p{L}*|strateg\p{L}*|estrategia|optimi[sz]\p{L}*|migra\p{L}*|audit\p{L}*|security|seguridad|prove|demuestra|step by step|paso a paso)(?!\p{L})/iu;
const HARD_CHARS = 1_500;
const CODE = /```|`[^`\n]+`|\b(function|const|let|class|import|def|SELECT|FROM)\b|[{};]\s*$|\w+\.(ts|tsx|js|py|go|rs|json|md|sh|yml|yaml|sql|css|html)\b|https?:\/\/|(^|\s)[~.]?\/[\w.-]+\//m;
const CONTINUE = /^(yes|yep|yeah|ok(ay)?|sure|go( ahead| on)?|do it|continue|proceed|please do|sounds good|retry|try again|продолж(?:и|ай|айте|ите|ить|им)|давай(?:те)?|дальше)(?=$|[^\p{L}\p{N}_])/iu;
const CONTINUE_ES = /^(si|dale|vale|claro|listo|sigue|seguimos|continua|adelante|procede|de acuerdo|esta bien|por supuesto|otra vez|de nuevo|reintenta|intenta(?:lo)?)(?!\p{L})/u;
const ACK_ES = /^(gracias|muchas gracias|genial|perfecto|excelente|buenisimo|que bien|entendido|jaja\p{L}*)[\s!¡.]*$/u;
const ACK = /^(thanks|thank you|thx|ty|cool|nice|great|perfect|awesome|got it|lol|haha)\b[\s!.]*$/i;
const SIMPLE_CHARS = 280;
const SIMPLE_LINES = 4;
const QUICK_CONTEXT_SHARE = 0.6;

/** Work worth the provider's largest model: long, or planning, design, debugging, research or analysis. */
export function isHardTurn(signals: TurnSignals): boolean {
  const text = signals.text.trim();
  return text.length > HARD_CHARS || HARD.test(text);
}

/** True for a word that only orders something done, in Spanish or English: "prepara", "tráeme", "send". */
export function isOrderWord(word: string): boolean {
  const plain = word.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
  return ACTION.test(plain) || ACTION_ES.test(word) || ORDER_ES.test(plain) || ORDER_FOR_ME_ES.test(plain);
}

export function classifyTurn(signals: TurnSignals): Exclude<TurnTier, "hard"> {
  const text = signals.text.trim();
  if (!text) return "complex";
  if (signals.attachments > 0) return "complex";
  if (text.length > SIMPLE_CHARS || text.split("\n").length > SIMPLE_LINES) return "complex";
  if (CODE.test(text)) return "complex";
  if (ACTION.test(text) || ACTION_ES.test(text)) return "complex";
  const plain = text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
  if (ORDER_ES.test(plain) || ORDER_FOR_ME_ES.test(plain)) return "complex";
  if (CONTINUE.test(text) || CONTINUE_ES.test(plain)) return "complex";
  if (signals.priorTurnUsedTools && !ACK.test(text) && !ACK_ES.test(plain)) return "complex";
  if ((text.match(/\?/g) ?? []).length > 2) return "complex";
  return "simple";
}

const FAST = /(^|[-_/. ])(haiku|flash|mini|nano|lite|small|fast|instant|spark|turbo|air)(?=$|[-_/. \d])/i;

const vendor = (id: string) => {
  const m = /^(gpt|claude|gemini|glm|deepseek|grok|qwen|mistral|llama|composer|kimi)/i.exec(id);
  return m ? m[1]!.toLowerCase() : null;
};

/** Same upstream provider only; among several, the first listed wins since engines list their newest first. */
export function fastModelFor(catalog: ModelCatalog | undefined, current: string, refused: ReadonlySet<string> = new Set()): string | undefined {
  if (!catalog) return undefined;
  const currentOption = catalog.options.find((option) => option.id === current);
  if (!currentOption || currentOption.custom) return undefined;
  if (FAST.test(current)) return current;
  const provider = currentOption.provider;
  const currentVendor = vendor(current);
  const pick = catalog.options.find((option) => {
    if (option.custom || refused.has(option.id) || !FAST.test(option.id)) return false;
    if (provider || option.provider) return option.provider === provider;
    const optionVendor = vendor(option.id);
    if (currentVendor || optionVendor) return optionVendor === currentVendor;
    return true;
  });
  return pick?.id;
}

const LARGE = /(^|[-_/. ])(opus|fable|pro|max|ultra|large|heavy)(?=$|[-_/. \d])/i;

/** The same provider's largest listed model, the first listed winning since engines list their newest first. */
export function largeModelFor(catalog: ModelCatalog | undefined, current: string, refused: ReadonlySet<string> = new Set()): string | undefined {
  if (!catalog) return undefined;
  const currentOption = catalog.options.find((option) => option.id === current);
  if (!currentOption || currentOption.custom) return undefined;
  if (LARGE.test(current) && !FAST.test(current)) return current;
  const provider = currentOption.provider;
  const currentVendor = vendor(current);
  return catalog.options.find((option) => {
    if (option.custom || refused.has(option.id) || !LARGE.test(option.id) || FAST.test(option.id)) return false;
    if (provider || option.provider) return option.provider === provider;
    const optionVendor = vendor(option.id);
    if (currentVendor || optionVendor) return optionVendor === currentVendor;
    return true;
  })?.id;
}

export interface RouteInput {
  conversational: boolean;
  /** The bot's Auto model: simple turns go to a quick model and hard ones to the provider's largest. */
  auto?: boolean;
  /** false when a person picked this thread's own model. */
  followsBotModel: boolean;
  automated: boolean;
  /** The thread's last measured context, so a long conversation never moves to a smaller window. */
  contextTokens?: number;
  signals: TurnSignals;
  model: string;
  effort?: EffortLevel;
  variant?: string;
  catalog?: ModelCatalog;
  /** Quick models this engine instance refused before. */
  refused?: ReadonlySet<string>;
  effortLevels?: readonly EffortLevel[];
}

export interface RouteResult {
  tier: TurnTier | null;
  model: string;
  effort?: EffortLevel;
  variant?: string;
  /** The picker label of the quick model when the turn was moved to it. */
  quickModel?: string;
}

export function routeTurn(input: RouteInput): RouteResult {
  const keep: RouteResult = { tier: null, model: input.model, effort: input.effort, variant: input.variant };
  if (!(input.conversational || input.auto) || !input.followsBotModel || input.automated) return keep;
  if (input.auto && isHardTurn(input.signals)) {
    const large = largeModelFor(input.catalog, input.model, input.refused);
    if (!large || large === input.model) return { ...keep, tier: "hard" };
    const option = input.catalog?.options.find((candidate) => candidate.id === large);
    return { tier: "hard", model: large, quickModel: option?.label ?? large };
  }
  const tier = classifyTurn(input.signals);
  if (tier === "complex") return { ...keep, tier };
  const fast = fastModelFor(input.catalog, input.model, input.refused);
  if (!fast || fast === input.model) {
    const low = input.effortLevels?.includes("low") ? "low" : input.effortLevels?.includes("none") ? "none" : undefined;
    return { ...keep, tier, effort: input.effort && low ? low : input.effort };
  }
  const option = input.catalog?.options.find((candidate) => candidate.id === fast);
  if (option?.contextWindow && (input.contextTokens ?? 0) > option.contextWindow * QUICK_CONTEXT_SHARE) return { ...keep, tier };
  // Effort and variant belong to the configured model; the quick model runs on its engine's defaults.
  return { tier, model: fast, quickModel: option?.label ?? fast };
}

/** Routines, webhooks, peer turns, card continuations and unattended runs pass `automated`. */
export function routeDirectTurn(
  bot: { replyStyle?: ReplyStyle; autoModel?: boolean; modelSelection: ModelSelection },
  task: { modelSelection?: ModelSelection; usage?: { context?: { tokens: number } } },
  path: readonly { role: string; kind?: string }[],
  message: { text: string; images: readonly unknown[]; videos?: readonly unknown[] },
  instance: { models?: ModelCatalog; quickModelsUsable?: () => boolean; adapter: { capabilities: { effortLevels?: readonly EffortLevel[]; modelVariants?: boolean } } },
  automated: boolean,
  refused?: ReadonlySet<string>,
): RouteResult {
  const lastAsk = path.findLastIndex((m) => m.role === "user" && m.kind === "text");
  return routeTurn({
    conversational: isConversational(bot.replyStyle),
    auto: bot.autoModel === true,
    followsBotModel: task.modelSelection === undefined,
    automated,
    signals: {
      text: message.text,
      attachments: message.images.length + (message.videos?.length ?? 0),
      priorTurnUsedTools: lastAsk >= 0 && path.slice(lastAsk + 1).some((m) => m.kind === "activity"),
    },
    model: bot.modelSelection.model,
    effort: bot.modelSelection.effort,
    variant: bot.modelSelection.variant,
    catalog: instance.quickModelsUsable?.() === false ? undefined : instance.models,
    refused,
    effortLevels: instance.models
      ? offeredEffortLevels({ models: instance.models, adapter: instance.adapter }, bot.modelSelection.model)
      : instance.adapter.capabilities.effortLevels,
    contextTokens: task.usage?.context?.tokens,
  });
}

/** The route, refused before any work starts when this engine cannot honor the effort or variant it names. */
export function checkedDirectRoute(...args: Parameters<typeof routeDirectTurn>): RouteResult {
  const route = routeDirectTurn(...args);
  const instance = args[4];
  assertModelVariantSupported({ variant: route.variant, effort: route.effort }, instance.adapter.capabilities);
  if (route.effort && !offeredEffortLevels(instance, route.model).includes(route.effort)) {
    throw Object.assign(new Error(`effort "${route.effort}" is not offered by this bot's engine — choose another level in settings`), { status: 409 });
  }
  return route;
}
