// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { BillingAccount, BillingPlans } from "@/lib/billing";
import { invoicesIn } from "@/lib/billing";
import { setLocale } from "@/lib/i18n";
import { ApiError } from "@/state/api";
import { BillingPlansPanel } from "./BillingPlansPanel";
import { BillingSettings, type BillingData } from "./BillingSettings";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PLANS: BillingPlans = {
  currency: "USD",
  plans: [
    { id: "starter", name: "Starter", monthly: 900, annual: 9000, features: ["3 bots", "Email support"], popular: false },
    { id: "pro", name: "Pro", monthly: 2900, annual: 29000, features: ["Unlimited bots", "Priority support"], popular: true },
    { id: "business", name: "Business", monthly: 7900, annual: 79000, features: ["Teams", "Audit log"], popular: false },
  ],
  extras: { cloudServer: { monthly: 1500 }, publication: { monthly: 500 } },
  team: { monthly: 1200 },
  trialCredit: { amount: 2000, days: 30 },
  providers: { paypal: true, stripe: true },
};
const ACCOUNT: BillingAccount = {
  plan: { id: "starter", name: "Starter", interval: "monthly", status: "active", provider: "paypal", paidUntil: "2027-01-04", cancelAtPeriodEnd: false },
  extras: [{ kind: "cloudServer", count: 2, monthly: 1500 }],
  credit: { amount: 1250, expiresAt: "2027-02-01" },
  owner: true,
};
const DATA: BillingData = {
  account: ACCOUNT, plans: PLANS,
  invoices: [
    { id: "in_2", date: "2026-12-04", amount: 900, currency: "USD", status: "paid", url: "https://pay.example/in_2" },
    { id: "in_1", date: "2025-11-04", amount: 900, currency: "USD", status: "refunded", url: "https://pay.example/in_1" },
    { id: "TX9", date: "2025-10-04", amount: 900, currency: "USD", status: "completed" },
  ],
};

let host: HTMLDivElement;
let root: Root;
let sent: Array<{ path: string; method: string; body: unknown }>;

beforeEach(() => {
  setLocale("en");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  sent = [];
  vi.stubGlobal("fetch", vi.fn(async (path: string, init?: RequestInit) => {
    sent.push({ path, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const answer = path === "/api/billing/checkout" ? { url: "https://pay.example/checkout/1" } : { ok: true };
    return new Response(JSON.stringify(answer), { status: 200, headers: { "content-type": "application/json" } });
  }));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const q = <T extends Element = HTMLElement>(selector: string) => document.body.querySelector<T & HTMLElement>(selector);
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 0)); });

async function show(load: () => Promise<BillingData>) {
  act(() => root.render(createElement(BillingSettings, { load, go: vi.fn() })));
  await settle();
}

describe("Plan & billing", () => {
  it("shows the plan, credit, extras with their price, the payment method and the invoices", async () => {
    await show(async () => DATA);
    const text = host.textContent ?? "";
    expect(q("[data-billing-plan]")?.dataset.billingPlan).toBe("starter");
    expect(text).toContain("Monthly · renews on Jan 4, 2027");
    expect(text).toContain("PayPal");
    expect(q("[data-billing-credit]")?.textContent).toBe("$12.50 · expires Feb 1, 2027");
    expect(q("[data-billing-extra=cloudServer]")?.textContent).toBe("$30 / month");
    expect(host.querySelectorAll("[data-billing-invoice]")).toHaveLength(3);
    expect(q("[data-billing-invoice=TX9]")?.textContent).toContain("Paid");
    expect(q("[data-billing-invoice=TX9] button"), "a PayPal payment has no invoice page to open").toBeNull();
    expect(q("[data-billing-invoice=in_2] button")).not.toBeNull();
    expect(q("[data-billing-upgrade]")?.className).toContain("ui-button-primary");
  });

  it("says plainly when the account server can't be reached, and tries again", async () => {
    const load = vi.fn(async (): Promise<BillingData> => { throw new ApiError("The account server can't be reached right now.", 502, { reason: "unreachable" }); });
    await show(load);
    expect(host.textContent).toContain("Can't reach Unelora's account server");
    await act(async () => host.querySelector<HTMLButtonElement>("button")!.click());
    await settle();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("shows nothing where the server offers no billing", async () => {
    await show(async () => { throw new ApiError("no", 404, { error: "Billing isn't offered on this server." }); });
    expect(host.innerHTML).toBe("");
  });

  it("asks before cancelling, and cancels only on the dialog's own button", async () => {
    await show(async () => DATA);
    await act(async () => q<HTMLButtonElement>("[data-billing-cancel]")!.click());
    expect(document.body.textContent).toContain("Cancel Starter?");
    expect(sent.filter((call) => call.path === "/api/billing/cancel")).toEqual([]);
    const confirm = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Cancel plan")!;
    await act(async () => confirm.click());
    await settle();
    expect(sent.filter((call) => call.path === "/api/billing/cancel")).toEqual([{ path: "/api/billing/cancel", method: "POST", body: undefined }]);
  });

  it("filters invoices by date", () => {
    const now = new Date(Date.UTC(2026, 11, 11));
    expect(invoicesIn(DATA.invoices, "all", now).map((invoice) => invoice.id)).toEqual(["in_2", "in_1", "TX9"]);
    expect(invoicesIn(DATA.invoices, "30d", now).map((invoice) => invoice.id)).toEqual(["in_2"]);
    expect(invoicesIn(DATA.invoices, "year", now).map((invoice) => invoice.id)).toEqual(["in_2"]);
    expect(invoicesIn(DATA.invoices, "12m", now).map((invoice) => invoice.id)).toEqual(["in_2"]);
  });
});

describe("Upgrade plan", () => {
  async function plans(open = vi.fn(async () => {}), providers = PLANS.providers) {
    act(() => root.render(createElement(BillingPlansPanel, { plans: { ...PLANS, providers }, account: ACCOUNT, onBack: vi.fn(), open })));
    await settle();
    return open;
  }

  it("marks the popular plan, starts with the newsletter unticked and offers PayPal first", async () => {
    await plans();
    expect(q("[data-billing-plan-card=pro] [data-billing-popular]")?.textContent).toBe("Most popular");
    expect(q("[data-billing-plan-card=starter] [data-billing-mine]")?.textContent).toBe("Your plan");
    expect(q<HTMLInputElement>("[data-billing-newsletter]")!.checked).toBe(false);
    const pay = [...host.querySelectorAll<HTMLButtonElement>("[data-billing-pay]")];
    expect(pay.map((button) => button.dataset.billingPay)).toEqual(["paypal", "stripe"]);
    expect(pay[0]!.className).toContain("ui-button-primary");
    expect(pay[1]!.className).not.toContain("ui-button-primary");
    expect(host.textContent).toContain("No data is shared with third parties.");
  });

  it("offers only PayPal while the card is switched off on the account server", async () => {
    await plans(undefined, { paypal: true, stripe: false });
    const pay = [...host.querySelectorAll<HTMLButtonElement>("[data-billing-pay]")];
    expect(pay.map((button) => button.dataset.billingPay)).toEqual(["paypal"]);
    expect(pay[0]!.className).toContain("ui-button-primary");
  });

  it("says so, with no pay button, when no payment method is on", async () => {
    await plans(undefined, { paypal: false, stripe: false });
    expect(host.querySelectorAll("[data-billing-pay]")).toHaveLength(0);
    expect(q("[data-billing-no-method]")?.textContent).toContain("No payment method is on yet");
  });

  it("checks out with newsletter false by default and opens the checkout address", async () => {
    const open = await plans();
    await act(async () => q<HTMLButtonElement>("[data-billing-pay=paypal]")!.click());
    await settle();
    expect(sent).toEqual([{ path: "/api/billing/checkout", method: "POST", body: { plan: "pro", interval: "monthly", provider: "paypal", newsletter: false } }]);
    expect(open).toHaveBeenCalledWith("https://pay.example/checkout/1");
  });

  it("sends the annual period, the card and the newsletter only when the person picked them", async () => {
    await plans();
    await act(async () => [...host.querySelectorAll<HTMLButtonElement>("[role=radio]")].find((button) => button.textContent === "Annual")!.click());
    expect(q("[data-billing-plan-card=pro]")?.textContent).toContain("$290");
    await act(async () => q<HTMLButtonElement>("[data-billing-choose=business]")!.click());
    await act(async () => q<HTMLInputElement>("[data-billing-newsletter]")!.click());
    await act(async () => q<HTMLButtonElement>("[data-billing-pay=stripe]")!.click());
    await settle();
    expect(sent.at(-1)?.body).toEqual({ plan: "business", interval: "annual", provider: "stripe", newsletter: true });
  });
});
