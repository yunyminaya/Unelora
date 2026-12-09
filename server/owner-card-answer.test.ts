import { describe, expect, it } from "vitest";

import { PASS, type RouteHandler } from "./routes/pass.ts";
import { answerableFromChat, answerThroughRoute, pendingApprovalIn } from "./owner-card-answer.ts";
import type { Message } from "./store.ts";

const card = (over: Partial<NonNullable<Message["card"]>> = {}) => ({ title: "Run npm test", subtitle: "in /work", options: ["Allow", "Deny"], requestType: "permission" as const, requestId: "r1", ...over });
const line = (over: Partial<NonNullable<Message["card"]>> = {}, id = "m1") => ({ id, role: "bot", kind: "options", card: card(over) }) as unknown as Message;

describe("answering a card from the owner's chat", () => {
  it("answers ordinary permissions and requests to send something, and nothing held for the owner in person", () => {
    expect(answerableFromChat(card())).toBe(true);
    expect(answerableFromChat(card({ outboundRequest: { tool: "send_email", app: "gmail" } }))).toBe(true);
    expect(answerableFromChat(card({ requestType: "question" }))).toBe(false);
    expect(answerableFromChat(card({ requestId: undefined }))).toBe(false);
    for (const held of [{ teamSetupRequest: {} }, { mcpRequest: {} }, { routineRequest: {} }, { skillRequest: {} }, { yourComputer: {} }, { approvalScope: "local-computer" }, { fixedOptions: true }]) {
      expect(answerableFromChat(card(held as never)), JSON.stringify(held)).toBe(false);
    }
  });

  it("finds the card the thread waits on: the last one not answered, dismissed or expired", () => {
    expect(pendingApprovalIn([])).toBeNull();
    expect(pendingApprovalIn([line({ answered: "Allow" })])).toBeNull();
    expect(pendingApprovalIn([line({ dismissed: true }), line({ expired: true }, "m2")])).toBeNull();
    expect(pendingApprovalIn([line({ answered: "Allow" }), line({ requestId: "r2", title: "Push", subtitle: "" }, "m2")])).toEqual({ requestId: "r2", title: "Push", detail: "", answerable: true });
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
