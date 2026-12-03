import { z } from "zod";

import { LONG_GOAL_CATEGORIES } from "../../shared/long-goals.ts";
import { longGoalList, wireGoal, type LongGoals } from "../host/long-goals.ts";
import type { WorkOrigin } from "../peer-provenance.ts";
import type { RequestAuth } from "../request-auth.ts";
import { PASS, type RouteHandler } from "./table.ts";

const LONG = 2_000;
const bodySchema = z.object({
  id: z.string().max(200).optional(),
  title: z.string().max(LONG).optional(),
  outcome: z.string().max(LONG).optional(),
  category: z.enum(LONG_GOAL_CATEGORIES).catch("other").optional(),
  parent: z.string().max(200).optional(),
  progress: z.number().finite().optional(),
  note: z.string().max(LONG).optional(),
  watch: z.string().max(LONG).optional(),
  nextStep: z.string().max(LONG).optional(),
  ask: z.string().max(LONG).optional(),
  options: z.array(z.string().max(LONG)).max(8).optional(),
  status: z.enum(["done", "dropped", "paused", "active"]).optional(),
}).strict();

export interface GoalToolDeps {
  goals: Pick<LongGoals, "create" | "update" | "list">;
  requireActive(): void;
  botId(): string;
  threadId(): string;
  refusal(): string | null;
  origin(): WorkOrigin;
  readBody(): Promise<unknown>;
}

export function createGoalToolRoutes(deps: GoalToolDeps): RouteHandler {
  return async ({ res, path, method, json }) => {
    if (path !== "/api/internal/long-goals") return PASS;
    if (method !== "POST") return json(res, 405, { error: "method not allowed" });
    deps.requireActive();
    const parsed = bodySchema.safeParse(await deps.readBody());
    if (!parsed.success) return json(res, 400, { error: `goal takes nothing (list), title and outcome (create; category: ${LONG_GOAL_CATEGORIES.join(", ")}; parent: a goal id; watch: a public https address to be woken for when it stops answering), or id and what changed (progress 0 to 99, note, nextStep, ask with options, status done, dropped, paused or active).` });
    const refused = deps.refusal();
    if (refused) return json(res, 403, { error: refused });
    const { id, parent, ...fields } = parsed.data;
    const botId = deps.botId(), threadId = deps.threadId();
    const here = () => deps.goals.list(botId).filter((goal) => goal.threadId === threadId);
    const listed = () => {
      const goals = here();
      return goals.length ? `Goals in this conversation:\n${longGoalList(goals)}` : "No goals in this conversation.";
    };
    if (!Object.keys(parsed.data).length) return json(res, 200, { text: listed() });
    if (!id) {
      const made = deps.goals.create({
        botId, threadId, title: fields.title ?? "", outcome: fields.outcome ?? "", ...(fields.category ? { category: fields.category } : {}),
        ...(parent ? { parentId: parent } : {}), ...(fields.watch ? { watch: fields.watch } : {}),
        ...(fields.nextStep ? { nextStep: fields.nextStep } : {}), origin: deps.origin(),
      });
      if (!made.ok) return json(res, 409, { error: made.error });
      return json(res, 201, { text: `Goal kept, id ${made.goal.id}. You are woken here about every ${made.goal.everyHours} hours, in the person's daytime. It is on your Goals page, where they can pause or remove it. Start on it now.` });
    }
    // Security: a conversation changes only the goals it holds, so one person's chat never reaches another's.
    if (!here().some((goal) => goal.id === id)) return json(res, 404, { error: `No goal here has that id. ${listed()}` });
    const done = deps.goals.update(botId, id, fields);
    if (!done.ok) return json(res, 409, { error: done.error });
    return json(res, 200, { text: done.goal.question ? "Asked. The goal waits until the person answers here; put the question and its options in your message." : `Saved: ${longGoalList([done.goal])}` });
  };
}

export interface GoalRoutesDeps {
  goals: Pick<LongGoals, "get" | "list" | "update" | "remove">;
  sees(auth: RequestAuth, threadId: string): boolean;
  refusal(auth: RequestAuth, threadId: string): string | null;
}

export function createGoalRoutes(deps: GoalRoutesDeps): RouteHandler {
  return async ({ res, path, method, auth, json, readBody, req }) => {
    const listed = /^\/api\/bots\/([\w-]+)\/goals$/.exec(path);
    if (listed) {
      if (method !== "GET") return json(res, 405, { error: "method not allowed" });
      return json(res, 200, { goals: deps.goals.list(listed[1]!).filter((goal) => deps.sees(auth, goal.threadId)).map(wireGoal) });
    }
    const match = /^\/api\/long-goals\/([\w-]+)$/.exec(path);
    if (!match) return PASS;
    if (method !== "PATCH" && method !== "DELETE") return json(res, 405, { error: "method not allowed" });
    const goal = deps.goals.get(match[1]!);
    if (!goal || !deps.sees(auth, goal.threadId)) return json(res, 404, { error: "That goal is gone." });
    const refused = deps.refusal(auth, goal.threadId);
    if (refused) return json(res, 403, { error: refused });
    if (method === "DELETE") {
      deps.goals.remove(goal.id);
      return json(res, 200, { ok: true });
    }
    const parsed = z.object({ status: z.enum(["paused", "active", "done", "dropped"]) }).strict().safeParse(await readBody(req));
    if (!parsed.success) return json(res, 400, { error: "status must be paused, active, done or dropped." });
    const changed = deps.goals.update(goal.botId, goal.id, { status: parsed.data.status });
    return changed.ok ? json(res, 200, { goal: wireGoal(changed.goal) }) : json(res, 409, { error: changed.error });
  };
}
