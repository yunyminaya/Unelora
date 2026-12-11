// The account server's billing API, under /billing/v1/ on OMB_ACCOUNTS_URL. Only this installation's id, its public key,
// signatures and the owner's own choices (plan, interval, provider, newsletter) go there: never usage, keys or chats.
import { z } from "zod";

import { billingAccountSchema, billingInvoicesSchema, billingPlansSchema, httpsUrlSchema, type BillingAccount, type BillingCheckout, type BillingExtraKind, type BillingInvoice, type BillingPlans } from "../../shared/billing.ts";
import type { InstallIdentity } from "./identity.ts";
import { signedHeaders } from "./signing.ts";

export const DEFAULT_ACCOUNTS_URL = "https://accounts.unelora.com";
const API = "/billing/v1";
const TIMEOUT_MS = 15_000;

export function accountsUrl(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.OMB_ACCOUNTS_URL?.trim();
  if (!raw) return DEFAULT_ACCOUNTS_URL;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" && !(url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))) return DEFAULT_ACCOUNTS_URL;
    return url.href.replace(/\/+$/u, "");
  } catch {
    return DEFAULT_ACCOUNTS_URL;
  }
}

/** The account server could not be reached, or answered with something that is not its API. */
export class BillingUnreachable extends Error {
  override name = "BillingUnreachable";
}

/** The account server answered and said no. */
export class BillingRefused extends Error {
  override name = "BillingRefused";
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export interface BillingClientOptions {
  baseUrl: string;
  /** Read on each signed request, so the identity is made only when billing is first used. */
  identity: () => InstallIdentity;
  fetch?: typeof fetch;
  now?: () => number;
  /** This Unelora's version, sent with each signed request so the owner panel can show it. */
  version?: string;
}

export interface BillingClient {
  plans(): Promise<BillingPlans>;
  account(): Promise<BillingAccount>;
  checkout(choice: BillingCheckout): Promise<{ url: string }>;
  cancel(): Promise<void>;
  invoices(): Promise<BillingInvoice[]>;
  licence(): Promise<string | null>;
  addExtra(kind: BillingExtraKind): Promise<void>;
  /** This installation's own Cloudflare tunnel: a random, unguessable name under the account server's zone, and the
   * connector token that runs it. Asking again gives the same name. */
  tunnel(): Promise<{ hostname: string; token: string }>;
}

const okSchema = z.object({ ok: z.literal(true) });
const licenceSchema = z.object({ licence: z.string().max(64 * 1024).nullable() });
const checkoutSchema = z.object({ url: httpsUrlSchema });
const tunnelSchema = z.object({
  hostname: z.string().max(253).regex(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/u),
  token: z.string().regex(/^[A-Za-z0-9+/_=-]{32,4096}$/u),
});

export function createBillingClient(options: BillingClientOptions): BillingClient {
  const send = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  let registered = false;

  async function call<T>(method: "GET" | "POST", path: string, schema: z.ZodType<T>, payload?: unknown, signed = true): Promise<T> {
    const url = new URL(`${options.baseUrl}${API}${path}`);
    const body = payload === undefined ? "" : JSON.stringify(payload);
    const headers: Record<string, string> = { accept: "application/json" };
    if (payload !== undefined) headers["content-type"] = "application/json";
    if (signed) Object.assign(headers, signedHeaders(options.identity(), method, `${url.pathname}${url.search}`, body, now()));
    if (signed && options.version) headers["x-unelora-version"] = options.version;
    let res: Response;
    try {
      res = await send(url, { method, headers, ...(payload === undefined ? {} : { body }), redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (error) {
      throw new BillingUnreachable(error instanceof Error ? error.message : String(error));
    }
    const answer: unknown = await res.json().catch(() => undefined);
    if (!res.ok) {
      const text = (answer as { error?: unknown } | undefined)?.error;
      if (res.status >= 500 || answer === undefined) throw new BillingUnreachable(`the account server answered ${res.status}`);
      throw new BillingRefused(typeof text === "string" && text.trim() ? text.trim().slice(0, 300) : `the account server answered ${res.status}`, res.status);
    }
    const parsed = schema.safeParse(answer);
    if (!parsed.success) throw new BillingUnreachable("the account server's answer was not understood");
    return parsed.data;
  }

  /** POST /installs is idempotent; it runs before this process's first signed request, and again after one fails. */
  async function signed<T>(method: "GET" | "POST", path: string, schema: z.ZodType<T>, payload?: unknown): Promise<T> {
    if (!registered) {
      const identity = options.identity();
      await call("POST", "/installs", okSchema, { installId: identity.installId, publicKey: identity.publicKey }, false);
      registered = true;
    }
    return call(method, path, schema, payload);
  }

  return {
    plans: () => call("GET", "/plans", billingPlansSchema, undefined, false),
    account: () => signed("GET", "/account", billingAccountSchema),
    checkout: (choice) => signed("POST", "/checkout", checkoutSchema, {
      plan: choice.plan, interval: choice.interval, provider: choice.provider, newsletter: choice.newsletter === true,
    }),
    cancel: async () => { await signed("POST", "/cancel", okSchema); },
    invoices: async () => (await signed("GET", "/invoices", billingInvoicesSchema)).invoices,
    licence: async () => (await signed("GET", "/licence", licenceSchema)).licence,
    addExtra: async (kind) => { await signed("POST", "/extras", okSchema, { kind }); },
    tunnel: () => signed("POST", "/tunnel", tunnelSchema),
  };
}
