// Plan & billing for this installation, read through the server's /api/billing/* routes.
import type { BillingAccount, BillingExtraKind, BillingFailure, BillingInterval, BillingInvoice, BillingPlan, BillingPlans, BillingProvider } from "../../shared/billing";
import { api, ApiError } from "@/state/api";
import { intlLocale } from "./i18n";

export type { BillingAccount, BillingExtraKind, BillingInterval, BillingInvoice, BillingPlan, BillingPlans, BillingProvider };

export function billingFailure(error: unknown): BillingFailure | "other" {
  if (!(error instanceof ApiError)) return "unreachable";
  const reason = error.body?.reason;
  return reason === "unreachable" || reason === "refused" || reason === "no_plan" ? reason : "other";
}

/** "$9", "$9.50" or "9,50 €", in the app's language. */
export function billingMoney(cents: number, currency: string): string {
  const whole = cents % 100 === 0;
  try {
    return new Intl.NumberFormat(intlLocale(), { style: "currency", currency, minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(whole ? 0 : 2)} ${currency}`;
  }
}

/** A YYYY-MM-DD day as the app's language writes it, the same everywhere in the world. */
export function billingDay(day: string): string {
  const [year, month, date] = day.split("-").map(Number);
  if (!year || !month || !date) return day;
  return new Date(Date.UTC(year, month - 1, date)).toLocaleDateString(intlLocale(), { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
}

export function planPrice(plan: BillingPlan, interval: BillingInterval): number {
  return interval === "annual" ? plan.annual : plan.monthly;
}

/** What a year costs paid monthly against paid at once, in whole percent; 0 when annual saves nothing. */
export function annualSaving(plans: readonly BillingPlan[]): number {
  const savings = plans.filter((plan) => plan.monthly > 0 && plan.annual > 0).map((plan) => 1 - plan.annual / (plan.monthly * 12));
  const best = savings.length ? Math.max(...savings) : 0;
  return best > 0 ? Math.round(best * 100) : 0;
}

export type InvoiceRange = "all" | "30d" | "12m" | "year";

export function invoicesIn(invoices: readonly BillingInvoice[], range: InvoiceRange, now: Date = new Date()): BillingInvoice[] {
  const sorted = [...invoices].sort((a, b) => b.date.localeCompare(a.date));
  if (range === "all") return sorted;
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const from = range === "year" ? `${now.getUTCFullYear()}-01-01`
    : new Date(today - (range === "30d" ? 30 : 365) * 86_400_000).toISOString().slice(0, 10);
  return sorted.filter((invoice) => invoice.date >= from);
}

export const loadBillingPlans = () => api<BillingPlans>("/api/billing/plans");
export const loadBillingAccount = () => api<BillingAccount>("/api/billing/account");
export const loadBillingInvoices = async () => (await api<{ invoices: BillingInvoice[] }>("/api/billing/invoices")).invoices;

export function startCheckout(choice: { plan: string; interval: BillingInterval; provider: BillingProvider; newsletter: boolean }) {
  return api<{ url: string }>("/api/billing/checkout", { method: "POST", body: JSON.stringify(choice) });
}

export const cancelBillingPlan = () => api<{ ok: true }>("/api/billing/cancel", { method: "POST" });
export const addBillingExtra = (kind: BillingExtraKind) => api<{ ok: true }>("/api/billing/extras", { method: "POST", body: JSON.stringify({ kind }) });
