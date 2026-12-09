import { describe, expect, it } from "vitest";

import { PASS, type RouteHandler } from "./routes/pass.ts";
import { answerableFromChat, answerThroughRoute } from "./owner-card-answer.ts";
import type { Message } from "./store.ts";

const card = (over: Partial<NonNullable<Message["card"]>> = {}) => ({ title: "Run npm test", subtitle: "in /work", options: ["Allow", "Deny"], requestType: "permission" as const, requestId: "r1", ...over });

describe("answering a card in place of the owner", () => {
  it("answers ordinary permissions and requests to send something, and nothing held for the owner in person", () => {
    expect(answerableFromChat(card())).toBe(true);
    expect(answerableFromChat(card({ outboundRequest: { tool: "send_email", app: "gmail" } }))).toBe(true);
    expect(answerableFromChat(card({ requestType: "question" }))).toBe(false);
    expect(answerableFromChat(card({ requestId: undefined }))).toBe(false);
    for (const held of [{ teamSetupRequest: {} }, { mcpRequest: {} }, { routineRequest: {} }, { skillRequest: {} }, { yourComputer: {} }, { approvalScope: "local-computer" }, { fixedOptions: true }]) {
      expect(answerableFromChat(card(held as never)), JSON.stringify(held)).toBe(false);
    }
  });

  it("goes through the answer route as Allow or Deny, and reports what the route said", async () => {
    const seen: Array<{ path: string; body: unknown; admin: boolean }> = [];
    const route = (status: number): RouteHandler => async (ctx) => {
      seen.push({ path: ctx.path, body: await ctx.readBody(ctx.req), admin: ctx.auth.scopes.includes("admin") });
      ctx.json(ctx.res, status, { ok: status < 300 });
    };
    expect(await answerThroughRoute(route(200), "t1", "r1", true)).toBe(true);
    expect(await answerThroughRoute(route(403), "t1", "r1", false)).toBe(false);
    expect(await answerThroughRoute(async () => PASS, "t1", "r1", true)).toBe(false);
    expect(seen).toEqual([
      { path: "/api/threads/t1/respond", body: { requestId: "r1", behavior: "allow" }, admin: true },
      { path: "/api/threads/t1/respond", body: { requestId: "r1", behavior: "deny" }, admin: true },
    ]);
  });
});
