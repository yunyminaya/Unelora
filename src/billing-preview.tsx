// Dev-only: Settings → Plan & billing of this installation, as its owner sees it, served at /billing-preview.html; not in
// the packaged app. Every request is answered here with test data, so it needs no server.
// ?view=billing|plans|free|unreachable&skin=midnight|daylight&lang=es
import { StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";

const params = new URLSearchParams(location.search);
const view = params.get("view") ?? "billing";

const PLANS = {
  currency: "USD",
  plans: [
    { id: "starter", name: "Starter", monthly: 900, annual: 9000, features: ["3 bots running at once", "Your own AI keys", "Email support"], popular: false },
    { id: "pro", name: "Pro", monthly: 2900, annual: 29000, features: ["Unlimited bots", "Automations and routines", "Publish pages", "Priority support"], popular: true },
    { id: "business", name: "Business", monthly: 7900, annual: 79000, features: ["Everything in Pro", "Team members and roles", "Audit log", "Help setting up"], popular: false },
  ],
  extras: { cloudServer: { monthly: 1500 }, publication: { monthly: 500 } },
  team: { monthly: 1200 },
  trialCredit: { amount: 2000, days: 30 },
  providers: { paypal: true, stripe: false },
};
const PAID = {
  plan: { id: "starter", name: "Starter", interval: "monthly", status: "active", provider: "paypal", paidUntil: "2027-01-04", cancelAtPeriodEnd: false },
  extras: [{ kind: "cloudServer", count: 2, monthly: 1500 }, { kind: "publication", count: 1, monthly: 500 }],
  credit: { amount: 1250, expiresAt: "2027-02-01" },
  owner: true,
};
const FREE = { plan: null, extras: [], credit: { amount: 2000, expiresAt: "2027-01-10" }, owner: true };
const INVOICES = { invoices: ["2026-12-04", "2026-11-04", "2026-10-04", "2026-09-04", "2025-12-04"].map((date, index) => ({
  id: `in_${index}`, date, amount: index === 0 ? 4900 : 3900, currency: "USD", status: index === 4 ? "refunded" : "paid", url: `https://pay.example.test/invoices/in_${index}`,
})) };

const CONFIG = {
  composio: { configured: false }, box: { configured: false }, vps: { configured: false, sshAlias: "" },
  rooms: { turnTimeoutMinutes: 10 }, localVm: { mode: "shared", maxInstances: 1 },
  profile: { name: "Maya Shah", email: "maya@example.test" }, features: { savedSteps: false },
  onboarding: { completedAt: "2026-01-01", version: 1, reelSeen: true, hintsSeen: [] },
  edition: { edition: "oss", features: [] }, browserProfiles: [], managedPolicy: null,
};
const ANSWERS: Record<string, unknown> = {
  "/api/instances": { instances: [] }, "/api/config": CONFIG,
  "/api/auth/session": { kind: "session", id: "s1", label: "Chrome on Mac", email: "maya@example.test", scopes: ["admin", "client"], expiresAt: 0 },
  "/api/routines": { routines: [], runs: [] }, "/api/webhooks": { webhooks: [], attempts: [] }, "/api/bots": { bots: [], groups: [] }, "/api/usage": { groups: [] },
  "/api/billing/plans": PLANS, "/api/billing/account": view === "free" ? FREE : PAID, "/api/billing/invoices": view === "free" ? { invoices: [] } : INVOICES,
  "/api/billing/checkout": { url: "https://pay.example.test/checkout" },
};
const realFetch = window.fetch.bind(window);
window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input instanceof Request ? input.url : input), location.href);
  if (url.origin !== location.origin || !(url.pathname.startsWith("/api/") || url.pathname.startsWith("/.well-known/"))) return realFetch(input, init);
  if (view === "unreachable" && url.pathname.startsWith("/api/billing/")) {
    return Promise.resolve(Response.json({ error: "The account server can't be reached right now.", reason: "unreachable" }, { status: 502 }));
  }
  return Promise.resolve(new Response(JSON.stringify(ANSWERS[url.pathname] ?? {}), { status: 200, headers: { "content-type": "application/json" } }));
};
class QuietEventSource {
  onopen: (() => void) | null = null; onerror: (() => void) | null = null; onmessage: ((event: { data: string }) => void) | null = null;
  readyState = 1;
  constructor(readonly url: string) { setTimeout(() => this.onmessage?.({ data: JSON.stringify({ kind: "hello", resumed: false, cursor: "run:0" }) }), 50); }
  addEventListener() {} removeEventListener() {} close() {}
}
Object.assign(window, { EventSource: QuietEventSource });

const [{ StoreProvider }, { useStoreDispatch, useStoreSelector }, { SettingsModal }, { applySkin, readSkin, SKIN_IDS }, { loadLocale }] = await Promise.all([
  import("@/state/store"), import("@/state/store-select"), import("@/components/SettingsModal"), import("@/lib/skins"), import("@/lib/i18n"),
]);

function SettingsView() {
  const loaded = useStoreSelector((app) => app.config !== null), open = useStoreSelector((app) => app.appSettingsOpen), dispatch = useStoreDispatch();
  useEffect(() => { if (loaded) dispatch({ type: "toggleAppSettings", open: true, section: "plan" }); }, [loaded, dispatch]);
  useEffect(() => {
    if (!open) return;
    const timer = setInterval(() => {
      if (!document.querySelector("[data-settings-page-body]")) {
        document.querySelector<HTMLElement>('[data-settings-page="plan"]')?.click();
        return;
      }
      if (view !== "plans" || document.querySelector("[data-billing-plans]")) return clearInterval(timer);
      document.querySelector<HTMLElement>("[data-billing-upgrade]")?.click();
    }, 100);
    return () => clearInterval(timer);
  }, [open]);
  return open ? <SettingsModal /> : null;
}

const asked = params.get("skin");
applySkin((SKIN_IDS as readonly string[]).includes(asked ?? "") ? asked as Parameters<typeof applySkin>[0] : readSkin());
await loadLocale(params.get("lang") ?? "en");
createRoot(document.getElementById("root")!).render(<StrictMode><StoreProvider><SettingsView /></StoreProvider></StrictMode>);
