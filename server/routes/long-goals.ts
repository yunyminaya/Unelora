import { z } from "zod";

import { LONG_GOAL_CATEGORIES, LONG_GOAL_LEVELS, LONG_GOAL_LIMITS } from "../../shared/long-goals.ts";
import { longGoalList, stricter, wireGoal, type LongGoals } from "../host/long-goals.ts";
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
  everyHours: z.number().finite().optional(),
  level: z.enum(LONG_GOAL_LEVELS).optional(),
  watch: z.string().max(LONG).optional(),
  nextStep: z.string().max(LONG).optional(),
  plan: z.array(z.string().max(LONG)).max(20).optional(),
  evidence: z.string().max(LONG).optional(),
  againHours: z.number().finite().optional(),
  propose: z.boolean().optional(),
  try: z.string().max(LONG).optional(),
  learned: z.string().max(LONG).optional(),
  ask: z.string().max(LONG).optional(),
  options: z.array(z.string().max(LONG)).max(8).optional(),
  status: z.enum(["done", "dropped", "paused", "active"]).optional(),
}).strict();

export interface GoalToolDeps {
  goals: Pick<LongGoals, "create" | "update" | "list" | "selfStarted">;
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
    const { id, parent, try: trial, propose, ...fields } = parsed.data;
    const botId = deps.botId(), threadId = deps.threadId();
    const here = () => deps.goals.list(botId).filter((goal) => goal.threadId === threadId);
    const listed = () => {
      const goals = here();
      return goals.length ? `Goals in this conversation:\n${longGoalList(goals)}` : "No goals in this conversation.";
    };
    if (!Object.keys(parsed.data).length) return json(res, 200, { text: listed() });
    // Security: pace and level are the person's; a bot working by itself changes neither.
    if ((fields.everyHours !== undefined || fields.level) && deps.goals.selfStarted(botId, threadId)) return json(res, 403, { error: "You started this work yourself, so everyHours and level stay as they are. Ask the person." });
    const alone = deps.goals.selfStarted(botId, threadId);
    if (!id) {
      // A goal nobody asked for waits for the person; a part of one they started does not.
      const proposed = propose === true || (alone && !parent);
      const made = deps.goals.create({
        botId, threadId, title: fields.title ?? "", outcome: fields.outcome ?? "", ...(fields.category ? { category: fields.category } : {}),
        ...(parent ? { parentId: parent } : {}), ...(fields.watch ? { watch: fields.watch } : {}), ...(fields.everyHours === undefined ? {} : { everyHours: fields.everyHours }), ...(fields.level ? { level: fields.level } : {}),
        ...(fields.nextStep ? { nextStep: fields.nextStep } : {}), ...(fields.plan ? { plan: fields.plan } : {}), proposed, origin: deps.origin(),
      });
      if (!made.ok) return json(res, 409, { error: made.error });
      if (made.goal.status === "proposed") return json(res, 201, { text: `Proposed, id ${made.goal.id}. Nothing runs until the person starts it on your Goals page or says yes here; say in one line why it would help.` });
      return json(res, 201, { text: `Goal kept, id ${made.goal.id}. You are woken here about every ${made.goal.everyHours} hours, in the person's daytime. It is on your Goals page, where they can pause or remove it. Start on it now.` });
    }
    // Security: a conversation changes only the goals it holds, so one person's chat never reaches another's.
    if (!here().some((goal) => goal.id === id)) return json(res, 404, { error: `No goal here has that id. ${listed()}` });
    const current = here().find((goal) => goal.id === id)!;
    // Security: a proposal starts on the person's word, never on the bot's own.
    if (current.status === "proposed" && alone && fields.status === "active") return json(res, 403, { error: "The person has not started this proposal." });
    if (fields.status === "done" && !fields.evidence?.trim()) return json(res, 409, { error: "Done needs evidence: what you looked up just now that shows the outcome is met." });
    // Security: only the person loosens a level, on the Goals page; the conversation can only tighten it.
    if (fields.level && stricter(current.level ?? "allowed", fields.level) !== fields.level) return json(res, 403, { error: "Only the person can loosen a goal's level, on your Goals page." });
    const done = deps.goals.update(botId, id, { ...fields, ...(trial ? { trial } : {}) });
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
    const parsed = z.object({
      status: z.enum(["paused", "active", "done", "dropped"]), level: z.enum(LONG_GOAL_LEVELS),
      everyHours: z.number().int().min(LONG_GOAL_LIMITS.minHours).max(LONG_GOAL_LIMITS.maxHours),
    }).partial().strict().refine((body) => Object.keys(body).length > 0).safeParse(await readBody(req));
    if (!parsed.success) return json(res, 400, { error: `Send status (paused, active, done or dropped), level (${LONG_GOAL_LEVELS.join(", ")}) or everyHours.` });
    const changed = deps.goals.update(goal.botId, goal.id, parsed.data);
    return changed.ok ? json(res, 200, { goal: wireGoal(changed.goal) }) : json(res, 409, { error: changed.error });
  };
}
