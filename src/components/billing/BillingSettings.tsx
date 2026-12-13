// Plan & billing for this installation: the plan, credit, extras, payment method, invoices and cancelling, with Upgrade
// opening the plans in the page.
import { useCallback, useEffect, useState } from "react";
import { ArrowUpRight } from "lucide-react";
import { openExternalLink } from "@/lib/app-links";
import {
  addBillingExtra, billingDay, billingFailure, billingMoney, cancelBillingPlan, invoicesIn, loadBillingAccount, loadBillingInvoices, loadBillingPlans,
  type BillingAccount, type BillingExtraKind, type BillingInvoice, type BillingPlans, type InvoiceRange,
} from "@/lib/billing";
import { t } from "@/lib/i18n";
import { ApiError } from "@/state/api";
import type { LocaleKey } from "@/locales";
import { ConfirmDialog } from "../ConfirmDialog";
import { Select } from "../Select";
import { SettingRow, SettingsEmptyRow, SettingsGroup, SettingsLinkRow, SettingsRows } from "../SettingsPrimitives";
import { BillingPlansPanel } from "./BillingPlansPanel";

export interface BillingData {
  account: BillingAccount;
  plans: BillingPlans | null;
  invoices: BillingInvoice[];
}

type Load = { state: "loading" } | { state: "off" } | { state: "ready"; data: BillingData } | { state: "unreachable" } | { state: "failed"; error: string };

const EXTRA_NAME: Record<BillingExtraKind, LocaleKey> = { cloudServer: "billing.extras.cloudServer", publication: "billing.extras.publication" };
const INVOICE_STATUS: Record<string, LocaleKey> = {
  paid: "billing.invoiceStatus.paid", completed: "billing.invoiceStatus.paid", open: "billing.invoiceStatus.open", refunded: "billing.invoiceStatus.refunded",
  failed: "billing.invoiceStatus.failed", void: "billing.invoiceStatus.void",
};
const RANGES: ReadonlyArray<{ value: InvoiceRange; key: LocaleKey }> = [
  { value: "all", key: "billing.invoices.all" }, { value: "30d", key: "billing.invoices.30d" },
  { value: "12m", key: "billing.invoices.12m" }, { value: "year", key: "billing.invoices.year" },
];

async function loadAll(): Promise<BillingData> {
  const [account, plans, invoices] = await Promise.all([loadBillingAccount(), loadBillingPlans().catch(() => null), loadBillingInvoices().catch(() => [])]);
  return { account, plans, invoices };
}

export function useBilling(load: () => Promise<BillingData> = loadAll) {
  const [status, setStatus] = useState<Load>({ state: "loading" });
  const refresh = useCallback(() => {
    let alive = true;
    load().then((data) => { if (alive) setStatus({ state: "ready", data }); }, (error: unknown) => {
      if (!alive) return;
      if (error instanceof ApiError && error.status === 404 && !error.body?.reason) return setStatus({ state: "off" });
      setStatus(billingFailure(error) === "unreachable" ? { state: "unreachable" } : { state: "failed", error: error instanceof Error ? error.message : String(error) });
    });
    return () => { alive = false; };
  }, [load]);
  useEffect(() => refresh(), [refresh]);
  return { status, refresh };
}

function planLine(account: BillingAccount): string {
  const plan = account.plan;
  if (!plan) return t("billing.plan.freeLine");
  if (plan.status === "past_due") return t("billing.plan.pastDue", { provider: t(`billing.provider.${plan.provider}`) });
  if (plan.status === "suspended") return t("billing.plan.suspended");
  const interval = t(`billing.interval.${plan.interval}`);
  const date = billingDay(plan.paidUntil);
  return plan.cancelAtPeriodEnd || plan.status === "cancelled" ? t("billing.plan.ends", { interval, date }) : t("billing.plan.renews", { interval, date });
}

function ErrorRows({ title, line, onRetry }: { title: string; line: string; onRetry: () => void }) {
  return (
    <SettingsGroup label={t("billing.plan.title")} block="billing">
      <SettingsRows>
        <div role="status" className="contents">
          <SettingRow title={title} subtitle={line}>
            <button type="button" className="ui-button" onClick={onRetry}>{t("billing.retry")}</button>
          </SettingRow>
        </div>
      </SettingsRows>
    </SettingsGroup>
  );
}

export interface BillingSettingsProps {
  /** Opens another Settings page (Spending, AI keys). */
  go?: (page: "usage" | "ai", anchor?: string) => void;
  /** The plans in the page: their title and the way back, in the window's header. */
  setSub?: (sub: { title: string; back: string; onBack: () => void } | null) => void;
  load?: () => Promise<BillingData>;
  /** Start on the plans (the preview's second screen). */
  startOnPlans?: boolean;
  /** The plans took the page, or gave it back. */
  onPlansShown?: (shown: boolean) => void;
}

export function BillingSettings({ go, setSub, load, startOnPlans = false, onPlansShown }: BillingSettingsProps) {
  const { status, refresh } = useBilling(load);
  const [upgrading, setUpgrading] = useState(startOnPlans);
  const [range, setRange] = useState<InvoiceRange>("all");
  const [cancelling, setCancelling] = useState(false);
  const [adding, setAdding] = useState<BillingExtraKind | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const plansShown = upgrading && status.state === "ready" && status.data.plans !== null;
  useEffect(() => { onPlansShown?.(plansShown); }, [onPlansShown, plansShown]);

  if (status.state === "off") return null;
  if (status.state === "loading") {
    return <SettingsGroup label={t("billing.plan.title")} block="billing"><SettingsRows><SettingsEmptyRow><span aria-busy="true">{t("billing.loading")}</span></SettingsEmptyRow></SettingsRows></SettingsGroup>;
  }
  if (status.state === "unreachable") return <ErrorRows title={t("billing.unreachable.title")} line={t("billing.unreachable.line")} onRetry={refresh} />;
  if (status.state === "failed") return <ErrorRows title={t("billing.failed.title")} line={status.error} onRetry={refresh} />;

  const { account, plans, invoices } = status.data;
  if (upgrading && plans) {
    return <BillingPlansPanel plans={plans} account={account} setSub={setSub} onBack={() => { setUpgrading(false); refresh(); }} />;
  }
  const plan = account.plan;
  const currency = plans?.currency ?? invoices[0]?.currency ?? "USD";
  const shown = invoicesIn(invoices, range);
  const cancellable = plan !== null && !plan.cancelAtPeriodEnd && plan.status !== "cancelled";
  const act = async (work: () => Promise<unknown>, failedKey: LocaleKey) => {
    setBusy(true);
    setNotice(null);
    try {
      await work();
      refresh();
    } catch (error) {
      setNotice(billingFailure(error) === "no_plan" ? t("billing.extras.needsPlan") : t(failedKey));
    } finally {
      setBusy(false);
      setCancelling(false);
      setAdding(null);
    }
  };

  return <>
    <SettingsGroup label={t("billing.plan.title")} block="billing" footnote={t("billing.privacy")}>
      {notice && <p role="status" className="px-4 text-[13px] leading-[18px] text-danger">{notice}</p>}
      <SettingsRows>
        <div data-billing-plan={plan?.id ?? "free"} className="contents">
          <SettingRow title={plan?.name ?? t("billing.plan.free")} subtitle={planLine(account)}>
            {plans && plans.plans.length > 0 && (
              <button type="button" data-billing-upgrade="" className="ui-button ui-button-primary" onClick={() => setUpgrading(true)}>{t("billing.upgrade")}</button>
            )}
          </SettingRow>
        </div>
        {plan && (
          <SettingRow title={t("billing.provider.title")}>
            <span className="text-[13px] leading-5 text-ink-secondary">{t(`billing.provider.${plan.provider}`)}</span>
          </SettingRow>
        )}
        {account.credit && (
          <SettingRow title={t("billing.credit.title")}>
            <span data-billing-credit="" className="text-[13px] leading-5 tabular-nums text-ink-secondary">
              {t("billing.credit.value", { amount: billingMoney(account.credit.amount, currency), date: billingDay(account.credit.expiresAt) })}
            </span>
          </SettingRow>
        )}
        {cancellable && (
          <SettingRow title={t("billing.cancel.title")}>
            <button type="button" data-billing-cancel="" data-danger="" className="settings-quiet cursor-pointer" disabled={busy} onClick={() => setCancelling(true)}>
              {t("settings.plan.cancelAction")}
            </button>
          </SettingRow>
        )}
      </SettingsRows>
    </SettingsGroup>

    <SettingsGroup label={t("billing.extras.title")} block="extras">
      <SettingsRows>
        {account.extras.filter((extra) => extra.count > 0).map((extra) => (
          <SettingRow key={extra.kind} title={t("billing.extras.count", { name: t(EXTRA_NAME[extra.kind]), count: extra.count })}>
            <span data-billing-extra={extra.kind} className="text-[13px] leading-5 tabular-nums text-ink-secondary">
              {t("billing.extras.perMonth", { amount: billingMoney(extra.monthly * extra.count, currency) })}
            </span>
          </SettingRow>
        ))}
        {account.extras.every((extra) => extra.count === 0) && <SettingsEmptyRow>{t("billing.extras.none")}</SettingsEmptyRow>}
        {plans && plan && (Object.keys(EXTRA_NAME) as BillingExtraKind[]).map((kind) => (
          <SettingRow key={`add-${kind}`} title={t(EXTRA_NAME[kind])} subtitle={t("billing.extras.perMonth", { amount: billingMoney(plans.extras[kind].monthly, currency) })}>
            <button type="button" data-billing-add={kind} className="ui-button" disabled={busy} onClick={() => setAdding(kind)}>{t("billing.extras.add")}</button>
          </SettingRow>
        ))}
      </SettingsRows>
    </SettingsGroup>

    <SettingsGroup label={t("billing.invoices.title")} block="invoices"
      actions={invoices.length > 0 ? (
        <Select variant="ghost" aria-label={t("billing.invoices.range")} value={range} onChange={(event) => setRange(event.target.value as InvoiceRange)}>
          {RANGES.map((option) => <option key={option.value} value={option.value}>{t(option.key)}</option>)}
        </Select>
      ) : undefined}>
      <SettingsRows>
        {shown.map((invoice) => (
          <div key={invoice.id} data-billing-invoice={invoice.id} className="contents">
            <SettingRow title={billingDay(invoice.date)} subtitle={INVOICE_STATUS[invoice.status] ? t(INVOICE_STATUS[invoice.status]!) : invoice.status}>
              <span className="text-[13px] leading-5 tabular-nums text-ink-secondary">{billingMoney(invoice.amount, invoice.currency)}</span>
              {invoice.url && (
                <button type="button" className="settings-quiet inline-flex cursor-pointer items-center gap-1" aria-label={t("billing.invoices.openAria", { date: billingDay(invoice.date) })}
                  onClick={() => void openExternalLink(invoice.url!).catch(() => {})}>
                  {t("billing.invoices.open")}<ArrowUpRight size={12} aria-hidden="true" />
                </button>
              )}
            </SettingRow>
          </div>
        ))}
        {shown.length === 0 && <SettingsEmptyRow>{t(invoices.length ? "billing.invoices.noneInRange" : "billing.invoices.none")}</SettingsEmptyRow>}
      </SettingsRows>
    </SettingsGroup>

    {go && (
      <SettingsGroup label={t("billing.usage.title")} block="billing-usage">
        <SettingsRows>
          <SettingsLinkRow title={t("settings.page.spending")} subtitle={t("billing.usage.spendingLine")} onClick={() => go("usage")} data={{ "data-billing-link": "usage" }} />
          <SettingsLinkRow title={t("settings.group.ai")} subtitle={t("billing.usage.keysLine")} onClick={() => go("ai", "ai-keys")} data={{ "data-billing-link": "keys" }} />
        </SettingsRows>
      </SettingsGroup>
    )}

    <ConfirmDialog open={cancelling} tone="danger" pending={busy}
      title={t("billing.cancel.confirmTitle", { plan: plan?.name ?? "" })}
      body={t("billing.cancel.confirmBody", { date: plan ? billingDay(plan.paidUntil) : "" })}
      confirmLabel={t("billing.cancel.confirm")} cancelLabel={t("billing.cancel.keep")}
      onCancel={() => setCancelling(false)} onConfirm={() => void act(cancelBillingPlan, "billing.cancel.failed")} />
    <ConfirmDialog open={adding !== null} tone="neutral" pending={busy}
      title={t("billing.extras.addTitle", { name: adding ? t(EXTRA_NAME[adding]) : "" })}
      body={t("billing.extras.addBody", { amount: adding && plans ? billingMoney(plans.extras[adding].monthly, currency) : "" })}
      confirmLabel={t("billing.extras.add")}
      onCancel={() => setAdding(null)} onConfirm={() => { const kind = adding; if (kind) void act(() => addBillingExtra(kind), "billing.extras.failed"); }} />
  </>;
}
