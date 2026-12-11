import { describe, expect, it } from "vitest";

import { codingRoute, modelHome, type CodingEngine } from "./coding-route.ts";

const ollama = { url: "http://127.0.0.1:11434/v1", model: "qwen3-coder" };
const openRouter = { url: "https://openrouter.ai/api/v1", model: "qwen/qwen3-coder" };

const engines: CodingEngine[] = [
  { instanceId: "other", driverKind: "openai-compat", models: { options: [{ id: "qwen3-coder" }] } },
  { instanceId: "router", driverKind: "openai-compat", models: { options: [{ id: "qwen/qwen3-coder" }] } },
  { instanceId: "groq", driverKind: "groq", models: { options: [{ id: "llama-3.3-70b-versatile" }] } },
  { instanceId: "claude", driverKind: "claudeAgent", models: { options: [{ id: "claude-default" }, { id: "ollama::qwen3-coder:latest" }] } },
  { instanceId: "pi", driverKind: "piAgent", models: { options: [{ id: "openrouter/qwen/qwen3-coder" }, { id: "ollama::qwen3-coder" }] } },
];
const configs: Record<string, unknown> = { other: ollama, router: openRouter };
const route = (instanceId: string, model: string, refused: (id: string) => boolean = () => false, list = engines) =>
  codingRoute({ current: { instanceId, model }, engines: list, config: (id) => configs[id], refusal: (selection) => refused(selection.instanceId) ? "no" : null });

describe("a code job for a bot on a chat engine", () => {
  it("runs a local server's model on Pi first, by its local id", () => {
    expect(route("other", "qwen3-coder")).toEqual({ selection: { instanceId: "pi", model: "ollama::qwen3-coder" } });
  });

  it("goes on to Claude or Codex for a local model when Pi can't open it, however the model's name is spelled", () => {
    expect(route("other", "qwen3-coder", (id) => id === "pi")).toEqual({ selection: { instanceId: "claude", model: "ollama::qwen3-coder:latest" } });
  });

  it("runs an OpenRouter model on Pi under Pi's name for the same model, never on Claude or Codex", () => {
    expect(route("router", "qwen/qwen3-coder")).toEqual({ selection: { instanceId: "pi", model: "openrouter/qwen/qwen3-coder" } });
    expect(route("router", "qwen/qwen3-coder", (id) => id === "pi")).toEqual({ none: expect.stringContaining("openrouter key") });
  });

  it("tries every coding engine here: OpenCode by provider name, an engine of the model's own maker by the same id", () => {
    const more: CodingEngine[] = [...engines,
      { instanceId: "oc", driverKind: "opencodeGo", models: { options: [{ id: "openrouter/qwen/qwen3-coder" }, { id: "qwen3-coder" }] } },
      { instanceId: "xgrok", driverKind: "grok", models: { options: [{ id: "grok-4" }] } },
      { instanceId: "grokcli", driverKind: "grokAgent", models: { options: [{ id: "grok-4" }] } },
    ];
    expect(route("router", "qwen/qwen3-coder", (id) => id === "pi", more)).toEqual({ selection: { instanceId: "oc", model: "openrouter/qwen/qwen3-coder" } });
    expect(route("xgrok", "grok-4", () => false, more)).toEqual({ selection: { instanceId: "grokcli", model: "grok-4" } });
    // A local server's model goes only to an engine that runs local servers, whatever another engine names alike.
    expect(route("other", "qwen3-coder", (id) => id === "pi" || id === "claude", more)).toEqual({ none: expect.stringContaining("qwen3-coder") });
  });

  it("says plainly when no coding engine here runs the model", () => {
    expect(route("groq", "llama-3.3-70b-versatile")).toEqual({ none: expect.stringContaining("No coding engine here runs llama-3.3-70b-versatile") });
  });

  it("leaves a bot already on a coding engine on its own model", () => {
    expect(route("claude", "claude-default")).toBeNull();
    expect(route("missing", "x")).toBeNull();
  });
});

describe("where a chat engine's model lives", () => {
  it("knows a local server, OpenRouter, and the providers Pi names", () => {
    expect(modelHome("openai-compat", ollama)).toEqual({ local: "http://loopback:11434" });
    expect(modelHome("openai-compat", openRouter)).toEqual({ provider: "openrouter" });
    expect(modelHome("openai-compat", { url: "https://api.example.com/v1" })).toBeNull();
    expect(modelHome("groq", undefined)).toEqual({ provider: "groq" });
    expect(modelHome("grok", undefined)).toEqual({ provider: "xai" });
    expect(modelHome("meta", undefined)).toBeNull();
  });
});
