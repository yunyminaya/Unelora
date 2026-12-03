import type { ToolCallContext, ToolCallResult } from "./agents-call.ts";
import type { Json } from "./agents-client.ts";

export const GOAL_TOOL_NAMES: ReadonlySet<string> = new Set(["goal"]);

function flat({ more, ...args }: Json): Json {
  return more && typeof more === "object" && !Array.isArray(more) ? { ...more, ...args } : args;
}

export async function callGoalTool(args: Json, context: ToolCallContext): Promise<ToolCallResult> {
  const { ok, body } = await context.client.apiResponse("/api/internal/long-goals", { method: "POST", body: JSON.stringify(flat(args)) });
  return ok ? { text: String(body.text ?? "") } : { text: String(body.error ?? "The goal was not saved. Try again shortly."), isError: true };
}

export const GOAL_TOOL_DEFINITIONS = [
  {
    name: "goal",
    description: "Keep here what the person wants reached over days and start on it: you are woken to move it forward. No args lists goals and what more takes; title+outcome creates (more.propose: your own idea); id updates.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        id: { type: "string" },
        title: { type: "string" },
        outcome: { type: "string" },
        more: { type: "object", additionalProperties: true },
      },
    },
  },
];
