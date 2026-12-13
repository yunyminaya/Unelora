// Unelora's own plans and billing, as the account server answers them and the owner's Settings reads them through
// /api/billing/*. Every amount is an integer number of cents in `currency`.
import { z } from "zod";

export const BILLING_INTERVALS = ["monthly", "annual"] as const;
export type BillingInterval = (typeof BILLING_INTERVALS)[number];
export const BILLING_PROVIDERS = ["paypal", "stripe"] as const;
export type BillingProvider = (typeof BILLING_PROVIDERS)[number];
export const BILLING_EXTRAS = ["cloudServer", "publication"] as const;
export type BillingExtraKind = (typeof BILLING_EXTRAS)[number];

const cents = z.number().int().nonnegative();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);
/** Security: the app opens these in the system browser, so nothing but an https address is taken. */
export const httpsUrlSchema = z.string().max(2048).refine((value) => {
  try { return new URL(value).protocol === "https:"; } catch { return false; }
}, "not an https address");

export const billingPlanSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(80),
  monthly: cents,
  annual: cents,
  features: z.array(z.string().max(200)).max(30),
  popular: z.boolean(),
});
export type BillingPlan = z.infer<typeof billingPlanSchema>;

/** GET /billing/v1/plans: what is on sale, read without signing. */
export const billingPlansSchema = z.object({
  currency: z.string().min(3).max(3),
  plans: z.array(billingPlanSchema).max(12),
  extras: z.object({ cloudServer: z.object({ monthly: cents }), publication: z.object({ monthly: cents }) }),
  team: z.object({ monthly: cents }),
  trialCredit: z.object({ amount: cents, days: z.number().int().nonnegative() }).nullable(),
  /** The payment methods the owner switched on and set up. A server that does not say offers PayPal only. */
  providers: z.object({ paypal: z.boolean(), stripe: z.boolean() }).default({ paypal: true, stripe: false }),
});
export type BillingPlans = z.infer<typeof billingPlansSchema>;

/** GET /billing/v1/account: this installation's plan. `plan` is null before anything was bought. */
export const billingAccountSchema = z.object({
  plan: z.object({
    id: z.string().min(1).max(64),
    name: z.string().min(1).max(80),
    interval: z.enum(BILLING_INTERVALS),
    status: z.enum(["active", "past_due", "cancelled", "suspended"]),
    provider: z.enum(BILLING_PROVIDERS),
    paidUntil: day,
    cancelAtPeriodEnd: z.boolean(),
  }).nullable(),
  extras: z.array(z.object({ kind: z.enum(BILLING_EXTRAS), count: z.number().int().nonnegative(), monthly: cents })).max(20),
  credit: z.object({ amount: cents, expiresAt: day }).nullable(),
  owner: z.boolean(),
});
export type BillingAccount = z.infer<typeof billingAccountSchema>;

export const billingInvoiceSchema = z.object({
  id: z.string().min(1).max(128),
  date: day,
  amount: cents,
  currency: z.string().min(3).max(3),
  status: z.string().min(1).max(32),
  /** Card invoices link to Stripe's page; PayPal payments come without one. */
  url: httpsUrlSchema.optional(),
});
export type BillingInvoice = z.infer<typeof billingInvoiceSchema>;
export const billingInvoicesSchema = z.object({ invoices: z.array(billingInvoiceSchema).max(500) });

/** POST /api/billing/checkout. `newsletter` is the person's own tick, never on by default. */
export const billingCheckoutSchema = z.object({
  plan: z.string().min(1).max(64),
  interval: z.enum(BILLING_INTERVALS),
  provider: z.enum(BILLING_PROVIDERS),
  newsletter: z.boolean().optional(),
});
export type BillingCheckout = z.infer<typeof billingCheckoutSchema>;

/** Why a billing request failed, beside its `error` text: the account server could not be reached, or it said no. */
export type BillingFailure = "unreachable" | "refused" | "no_plan";
