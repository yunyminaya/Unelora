import { describe, expect, it } from "vitest";

import { classifyTurn, fastModelFor, isHardTurn, largeModelFor, routeDirectTurn, routeTurn, type RouteInput } from "./turn-route.ts";
import type { ModelCatalog } from "./contracts.ts";

const plain = { attachments: 0, priorTurnUsedTools: false };

describe("classifyTurn", () => {
  it.each([
    "hey, how are you?",
    "what's the capital of france",
    "thanks!",
    "شلونك اليوم؟",
  ])("a short chat line is simple: %s", (text) => {
    expect(classifyTurn({ ...plain, text })).toBe("simple");
  });

  it.each([
    "fix the failing test in server/index.ts",
    "can you research flights to tokyo next week",
    "what does `useMemo` do here",
    "here is my code:\n```js\nconst a = 1\n```",
    "a".repeat(400),
    "one?\ntwo?\nthree?\nfour?\nfive?",
    "why? how? when?",
  ])("work, code or a long ask is complex: %s", (text) => {
    expect(classifyTurn({ ...plain, text })).toBe("complex");
  });

  it.each(["tráeme el informe", "léeme los mensajes", "pásame el archivo", "ayúdame con esto", "sácame una cita", "dame el informe de ventas"])("takes an order with an attached pronoun as work: %s", (text) => {
    expect(classifyTurn({ text, attachments: 0, priorTurnUsedTools: false })).toBe("complex");
  });

  it.each(["¿qué pasa?", "¿qué te pasa?", "le gusta el café", "buenas tardes"])("keeps small talk quick: %s", (text) => {
    expect(classifyTurn({ text, attachments: 0, priorTurnUsedTools: false })).toBe("simple");
  });

  it("treats attachments as complex", () => {
    expect(classifyTurn({ text: "what is this", attachments: 1, priorTurnUsedTools: false })).toBe("complex");
  });

  it("keeps a go-ahead on the full model, with or without earlier tool work", () => {
    expect(classifyTurn({ text: "yes do it", attachments: 0, priorTurnUsedTools: true })).toBe("complex");
    expect(classifyTurn({ text: "sure", attachments: 0, priorTurnUsedTools: false })).toBe("complex");
  });

  it("keeps a follow-up after tool work on the full model, but not a thank you", () => {
    expect(classifyTurn({ text: "and the other one?", attachments: 0, priorTurnUsedTools: true })).toBe("complex");
    expect(classifyTurn({ text: "thanks!", attachments: 0, priorTurnUsedTools: true })).toBe("simple");
  });

  it.each([
    "Продолжи",
    "продолжай",
    "Продолжайте, пожалуйста",
    "давай дальше",
    "дальше",
  ])("a Russian continuation is complex: %s", (text) => {
    expect(classifyTurn({ ...plain, text })).toBe("complex");
  });
});

const claude: ModelCatalog = {
  default: "claude-sonnet-5",
  options: [
    { id: "claude-opus-5", label: "Claude Opus 5" },
    { id: "claude-sonnet-5", label: "Claude Sonnet 5" },
    { id: "claude-haiku-4-5", label: "Claude Haiku 4.5" },
  ],
};
const mixed: ModelCatalog = {
  default: "a",
  options: [
    { id: "gpt-5.4", label: "GPT 5.4", provider: "openai" },
    { id: "gemini-3.8-flash", label: "Gemini Flash", provider: "google" },
    { id: "gpt-5.4-mini", label: "GPT 5.4 Mini", provider: "openai" },
  ],
};

describe("fastModelFor", () => {
  it("finds the engine's quick variant", () => {
    expect(fastModelFor(claude, "claude-opus-5")).toBe("claude-haiku-4-5");
  });

  it("never crosses to another provider", () => {
    expect(fastModelFor(mixed, "gpt-5.4")).toBe("gpt-5.4-mini");
    expect(fastModelFor({ default: "x", options: [{ id: "x", label: "X", provider: "openai" }, { id: "y-flash", label: "Y", provider: "google" }] }, "x")).toBeUndefined();
  });

  it("skips a quick model the engine refused before", () => {
    expect(fastModelFor(mixed, "gpt-5.4", new Set(["gpt-5.4-mini"]))).toBeUndefined();
    expect(fastModelFor(claude, "claude-opus-5", new Set(["gpt-5.4-mini"]))).toBe("claude-haiku-4-5");
  });

  it("keeps a model that is already fast, and gives up without a catalog", () => {
    expect(fastModelFor(claude, "claude-haiku-4-5")).toBe("claude-haiku-4-5");
    expect(fastModelFor(undefined, "claude-opus-5")).toBeUndefined();
  });

  it("does not treat two absent provider identities from different model families as compatible", () => {
    const catalog: ModelCatalog = {
      default: "gpt-6.1-sol",
      options: [
        { id: "gpt-6.1-sol", label: "GPT-6.1-Sol" },
        { id: "glm-5.3-flash", label: "GLM-5.3-Flash" },
      ],
    };
    expect(fastModelFor(catalog, "gpt-6.1-sol")).toBeUndefined();
  });

  it("does not guess a provider when the selected model is absent from the catalog", () => {
    expect(fastModelFor(mixed, "unlisted-model")).toBeUndefined();
  });

  it("does not substitute a fast model for a custom model", () => {
    expect(fastModelFor({
      default: "custom-model",
      options: [
        { id: "custom-model", label: "Custom", provider: "openai", custom: true },
        { id: "gpt-5.4-mini", label: "Mini", provider: "openai" },
      ],
    }, "custom-model")).toBeUndefined();
  });

  it("does not substitute an unqualified candidate for a provider-tagged model", () => {
    expect(fastModelFor({
      default: "gpt-6.1-sol",
      options: [
        { id: "gpt-6.1-sol", label: "GPT", provider: "openai" },
        { id: "glm-5.3-flash", label: "GLM Flash" },
      ],
    }, "gpt-6.1-sol")).toBeUndefined();
  });
});

describe("routeTurn", () => {
  const base: RouteInput = {
    conversational: true, followsBotModel: true, automated: false,
    signals: { text: "hi there", ...plain },
    model: "claude-opus-5", effort: "high", variant: "v", catalog: claude, effortLevels: ["low", "medium", "high"],
  };

  it("moves a simple line of a conversational bot to the quick model", () => {
    expect(routeTurn(base)).toEqual({ tier: "simple", model: "claude-haiku-4-5", quickModel: "Claude Haiku 4.5" });
  });

  it("keeps the configured model and effort for complex work", () => {
    expect(routeTurn({ ...base, signals: { ...base.signals, text: "deploy the app" } })).toEqual({ tier: "complex", model: "claude-opus-5", effort: "high", variant: "v" });
  });

  it("changes nothing for a default bot, a picked thread model or an automated turn", () => {
    const kept = { tier: null, model: "claude-opus-5", effort: "high", variant: "v" };
    expect(routeTurn({ ...base, conversational: false })).toEqual(kept);
    expect(routeTurn({ ...base, followsBotModel: false })).toEqual(kept);
    expect(routeTurn({ ...base, automated: true })).toEqual(kept);
  });

  it("lowers an explicit effort when the engine has no quick model", () => {
    expect(routeTurn({ ...base, catalog: { default: "x", options: [{ id: "claude-opus-5", label: "Opus" }] } }))
      .toEqual({ tier: "simple", model: "claude-opus-5", effort: "low", variant: "v" });
  });
});

describe("long conversations", () => {
  const windowed: ModelCatalog = { default: "claude-opus-5", options: [
    { id: "claude-opus-5", label: "Claude Opus 5", contextWindow: 1_000_000 },
    { id: "claude-haiku-4-5", label: "Claude Haiku 4.5", contextWindow: 200_000 },
  ] };
  const input: RouteInput = {
    conversational: true, followsBotModel: true, automated: false, signals: { text: "hi there", ...plain },
    model: "claude-opus-5", effort: "high", catalog: windowed,
  };

  it("stays on the configured model when the thread would crowd the quick model's window", () => {
    expect(routeTurn({ ...input, contextTokens: 150_000 })).toEqual({ tier: "simple", model: "claude-opus-5", effort: "high", variant: undefined });
    expect(routeTurn({ ...input, contextTokens: 40_000 }).quickModel).toBe("Claude Haiku 4.5");
  });
});

describe("routeDirectTurn", () => {
  const bot = { replyStyle: "conversational" as const, modelSelection: { instanceId: "claude", model: "claude-opus-5" } };
  const instance = { models: claude, adapter: { capabilities: { effortLevels: ["low", "high"] as const } } };
  const message = { text: "and the other one?", images: [] };

  it("reads tool use after the last ask from the thread", () => {
    const quiet = [{ role: "user", kind: "text" }, { role: "bot", kind: "text" }];
    const worked = [{ role: "user", kind: "text" }, { role: "bot", kind: "activity" }, { role: "bot", kind: "text" }];
    expect(routeDirectTurn(bot, {}, quiet, message, instance, false).quickModel).toBe("Claude Haiku 4.5");
    expect(routeDirectTurn(bot, {}, worked, message, instance, false).tier).toBe("complex");
  });

  it("keeps a message whose only attachment is a video on the configured model", () => {
    const video = { text: "and the other one?", images: [], videos: [{ path: "/attachments/clip.mp4" }] };
    const route = routeDirectTurn(bot, {}, [], video, instance, false);
    expect(route.tier).toBe("complex");
    expect(route.quickModel).toBeUndefined();
  });

  it("never moves a short line when the sign-in can refuse a catalog model, as Codex on a ChatGPT account does", () => {
    const codex = { models: mixed, adapter: { capabilities: { effortLevels: ["low", "high"] as const } } };
    const own = { replyStyle: "conversational" as const, modelSelection: { instanceId: "codex", model: "gpt-5.4", effort: "high" as const } };
    const hi = { text: "hey, how are you?", images: [] };
    expect(routeDirectTurn(own, {}, [], hi, codex, false).model).toBe("gpt-5.4-mini");
    expect(routeDirectTurn(own, {}, [], hi, { ...codex, quickModelsUsable: () => false }, false))
      .toEqual({ tier: "simple", model: "gpt-5.4", effort: "low", variant: undefined });
    expect(routeDirectTurn(own, {}, [], hi, codex, false, new Set(["gpt-5.4-mini"])).quickModel).toBeUndefined();
  });

  it("leaves a thread with its own model and an automated turn alone", () => {
    expect(routeDirectTurn(bot, { modelSelection: bot.modelSelection }, [], message, instance, false).tier).toBeNull();
    expect(routeDirectTurn(bot, {}, [], message, instance, true).tier).toBeNull();
  });

  it.each(["Продолжи", "продолжай", "давай дальше", "дальше"])(
    "keeps a Russian continuation on the configured model and effort: %s",
    (text) => {
      const codexBot = { replyStyle: "conversational" as const, modelSelection: { instanceId: "codex", model: "gpt-6.1-sol", effort: "high" as const } };
      const codexInstance = {
        models: {
          default: "gpt-6.1-sol",
          options: [
            { id: "gpt-6.1-sol", label: "GPT-6.1-Sol" },
            { id: "glm-5.3-flash", label: "GLM-5.3-Flash" },
          ],
        },
        adapter: { capabilities: { effortLevels: ["low", "high"] as const } },
      };
      expect(routeDirectTurn(codexBot, {}, [{ role: "bot", kind: "compaction" }], { text, images: [] }, codexInstance, false)).toEqual({
        tier: "complex",
        model: "gpt-6.1-sol",
        effort: "high",
        variant: undefined,
      });
    },
  );

  it("respects per-model effortLevels when stepping down a conversational turn", () => {
    const codexBot = { replyStyle: "conversational" as const, modelSelection: { instanceId: "codex", model: "gpt-5.4", effort: "ultra" as const } };
    const codexInstance = {
      models: {
        default: "gpt-5.4",
        options: [{ id: "gpt-5.4", label: "GPT-5.4", effortLevels: ["medium", "high", "ultra"] as const }],
      },
      adapter: { capabilities: { effortLevels: ["low", "medium", "high", "ultra"] as const } },
    };
    const hi = { text: "hey, how are you?", images: [] };
    expect(routeDirectTurn(codexBot, {}, [], hi, codexInstance, false)).toEqual({
      tier: "simple",
      model: "gpt-5.4",
      effort: "ultra",
      variant: undefined,
    });
  });
});

describe("Auto model", () => {
  const claude: ModelCatalog = {
    default: "claude-sonnet-5-5",
    options: [
      { id: "claude-fable-5-2", label: "Fable 5.2", provider: "anthropic" },
      { id: "claude-opus-5-5", label: "Opus 5.5", provider: "anthropic" },
      { id: "claude-sonnet-5-5", label: "Sonnet 5.5", provider: "anthropic" },
      { id: "claude-haiku-5-5", label: "Haiku 5.5", provider: "anthropic" },
      { id: "gpt-6-pro", label: "GPT-6 Pro", provider: "openai" },
    ],
  };
  const auto: RouteInput = {
    conversational: false, auto: true, followsBotModel: true, automated: false,
    signals: { text: "", attachments: 0, priorTurnUsedTools: false },
    model: "claude-sonnet-5-5", effort: "medium", catalog: claude,
  };
  const turn = (text: string, more: Partial<RouteInput> = {}) => routeTurn({ ...auto, ...more, signals: { ...auto.signals, text } });

  it("answers a greeting on the provider's fastest model", () => {
    expect(turn("hola, ¿cómo estás?")).toMatchObject({ tier: "simple", model: "claude-haiku-5-5", quickModel: "Haiku 5.5" });
  });

  it("sends planning, debugging and research to the provider's largest model, never another provider's", () => {
    expect(turn("Plan the migration of our billing service to the new queue")).toMatchObject({ tier: "hard", model: "claude-fable-5-2" });
    expect(turn("depura por qué falla el inicio de sesión en producción")).toMatchObject({ tier: "hard", model: "claude-fable-5-2" });
    expect(largeModelFor(claude, "claude-sonnet-5-5")).toBe("claude-fable-5-2");
  });

  it("keeps ordinary work on the bot's own model and effort", () => {
    expect(turn("write a short reply to Ana thanking her")).toEqual({ tier: "complex", model: "claude-sonnet-5-5", effort: "medium", variant: undefined });
    expect(turn("arregla el botón de enviar")).toMatchObject({ tier: "complex", model: "claude-sonnet-5-5" });
  });

  it("never moves a thread with its own model, an automated turn, or a bot with Auto off", () => {
    const hard = "Plan the migration of our billing service";
    expect(turn(hard, { followsBotModel: false }).model).toBe("claude-sonnet-5-5");
    expect(turn(hard, { automated: true }).model).toBe("claude-sonnet-5-5");
    expect(turn(hard, { auto: false }).model).toBe("claude-sonnet-5-5");
    expect(turn("hola", { auto: false }).model).toBe("claude-sonnet-5-5");
  });

  it("stays put when the provider lists no larger model", () => {
    const small: ModelCatalog = { default: "gpt-6-mini", options: [{ id: "gpt-6-mini", label: "Mini", provider: "openai" }] };
    expect(turn("Plan the launch", { model: "gpt-6-mini", catalog: small })).toMatchObject({ tier: "hard", model: "gpt-6-mini" });
    expect(isHardTurn({ text: "hola", attachments: 0, priorTurnUsedTools: false })).toBe(false);
  });
});

describe("short Spanish messages", () => {
  const tier = (text: string, priorTurnUsedTools = false) => classifyTurn({ text, attachments: 0, priorTurnUsedTools });

  it.each(["sí", "si", "dale", "continúa", "sigue", "adelante", "hazlo", "publícalo", "termínalo", "llama a Pedro", "mándale un correo a Ana", "págalo", "cóbrale a Luis", "dile que ya voy", "Recuérdame la cita", "ponlo en la agenda", "súbelo"])(
    "gives an order the bot's own model: %s", (text) => expect(tier(text)).toBe("complex"));

  it.each(["hola", "buenos días", "¿cómo te llamas?", "¿qué hora es?", "me gusta la comida", "¿quién eres?"])(
    "leaves small talk to the quick model: %s", (text) => expect(tier(text)).toBe("simple"));

  it("takes thanks after a working turn as small talk", () => {
    expect(tier("gracias", true)).toBe("simple");
    expect(tier("¿y el otro?", true)).toBe("complex");
  });
});
