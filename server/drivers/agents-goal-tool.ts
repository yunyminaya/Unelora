import type { ToolCallContext, ToolCallResult } from "./agents-call.ts";
import type { Json } from "./agents-client.ts";

export const GOAL_TOOL_NAMES: ReadonlySet<string> = new Set(["goal"]);

export async function callGoalTool(args: Json, context: ToolCallContext): Promise<ToolCallResult> {
  const { ok, body } = await context.client.apiResponse("/api/internal/long-goals", { method: "POST", body: JSON.stringify(args) });
  return ok ? { text: String(body.text ?? "") } : { text: String(body.error ?? "The goal was not saved. Try again shortly."), isError: true };
}

export const GOAL_TOOL_DEFINITIONS = [
  {
    name: "goal",
    description: "Goals reached over days: you are woken here to move each forward. No args lists; title+outcome creates (propose: your own idea); id updates.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        id: { type: "string" },
        title: { type: "string" },
        outcome: { type: "string" },
        category: { type: "string" },
        parent: { type: "string" },
        progress: { type: "number" },
        note: { type: "string" },
        watch: { type: "string", description: "https site to wake you if down" },
        everyHours: { type: "number", description: "pace" },
        level: { type: "string", description: "prepare, ask, allowed" },
        nextStep: { type: "string" },
        try: { type: "string" },
        learned: { type: "string" },
        plan: { type: "array", items: { type: "string" } },
        evidence: { type: "string", description: "looked up; for done" },
        againHours: { type: "number" },
        propose: { type: "boolean" },
        ask: { type: "string" },
        options: { type: "array", items: { type: "string" } },
        status: { type: "string", description: "done, dropped, paused, active" },
      },
    },
  },
];
