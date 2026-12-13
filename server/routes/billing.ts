// /api/billing/*: the owner's Plan & billing in Settings, answered from the account server. Owner or admin only, and off
// where this server is not billed on its own (a Cloud home, a hosted workspace).
import { z } from "zod";

import { BILLING_EXTRAS, billingCheckoutSchema, type BillingFailure } from "../../shared/billing.ts";
import { BillingRefused, BillingUnreachable } from "../billing/client.ts";
import type { BillingService } from "../billing/service.ts";
import { ownerOrAdmin, type RequestAuth } from "../request-auth.ts";
import { PASS, type RouteContext, type RouteHandler } from "./table.ts";

export const BILLING_PREFIX = "/api/billing/";

const extraSchema = z.object({ kind: z.enum(BILLING_EXTRAS) });

type Reply = { status: number; body: Record<string, unknown> };

const failure = (status: number, reason: BillingFailure, error: string): Reply => ({ status, body: { error, reason } });

async function answer(work: () => Promise<Record<string, unknown>>, log: (line: string) => void): Promise<Reply> {
  try {
    return { status: 200, body: await work() };
  } catch (error) {
    if (error instanceof BillingRefused) {
      // Never the account server's own 401 or 403: the app would take those as its own session ending.
      return error.status === 402 ? failure(402, "no_plan", error.message) : failure(422, "refused", error.message);
    }
    if (error instanceof BillingUnreachable) return failure(502, "unreachable", "The account server can't be reached right now.");
    log(`billing: ${error instanceof Error ? error.message : String(error)}`);
    return failure(500, "refused", "Billing isn't available on this installation right now.");
  }
}

export function createBillingRoutes(deps: {
  billing: BillingService | null;
  ownerOrAdmin?: (auth: RequestAuth) => boolean;
  log?: (line: string) => void;
}): RouteHandler {
  const owner = deps.ownerOrAdmin ?? ownerOrAdmin;
  const log = deps.log ?? ((line: string) => console.warn(line));
  return async ({ req, res, path, method, auth, json, readBody }: RouteContext) => {
    if (!path.startsWith(BILLING_PREFIX)) return PASS;
    const billing = deps.billing;
    if (!billing) return json(res, 404, { error: "Billing isn't offered on this server." });
    if (!owner(auth)) return json(res, 403, { error: "Only the owner or an admin manages billing." });
    res.setHeader?.("cache-control", "no-store");
    const route = `${method} ${path.slice(BILLING_PREFIX.length)}`;
    const send = (reply: Reply) => json(res, reply.status, reply.body);
    switch (route) {
      case "GET plans":
        return send(await answer(async () => ({ ...(await billing.client.plans()) }), log));
      case "GET account":
        return send(await answer(async () => ({ ...(await billing.client.account()) }), log));
      case "GET invoices":
        return send(await answer(async () => ({ invoices: await billing.client.invoices() }), log));
      case "POST checkout": {
        const parsed = billingCheckoutSchema.safeParse(await readBody(req).catch(() => null));
        if (!parsed.success) return json(res, 400, { error: "Choose a plan, monthly or annual, and PayPal or card." });
        return send(await answer(async () => billing.client.checkout({ ...parsed.data, newsletter: parsed.data.newsletter === true }), log));
      }
      case "POST cancel":
        return send(await answer(async () => { await billing.client.cancel(); return { ok: true }; }, log));
      case "POST extras": {
        const parsed = extraSchema.safeParse(await readBody(req).catch(() => null));
        if (!parsed.success) return json(res, 400, { error: "Name the extra to add." });
        return send(await answer(async () => { await billing.client.addExtra(parsed.data.kind); return { ok: true }; }, log));
      }
      case "POST licence":
        return send(await answer(async () => ({ licence: await billing.syncLicence() }), log));
      default:
        return json(res, 404, { error: `no route for ${method} ${path}` });
    }
  };
}
