// Upgrade plan, in the page: monthly or annual, the plans as cards, then PayPal or card. Paying opens the checkout in the
// system browser; nothing is bought here.
import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Check, ChevronLeft, Lock } from "lucide-react";
import { openExternalLink } from "@/lib/app-links";
import { BILLING_PROVIDERS } from "../../../shared/billing";
import { annualSaving, billingMoney, planPrice, startCheckout, type BillingAccount, type BillingInterval, type BillingPlans, type BillingProvider } from "@/lib/billing";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { Tag } from "../cloud-buy/parts";
import { Segmented } from "../SettingsPrimitives";

/** Cards side by side on a wide page, written out for Tailwind to find. */
const COLUMNS: Record<number, string> = { 1: "@lg/plans:grid-cols-1", 2: "@lg/plans:grid-cols-2", 3: "@lg/plans:grid-cols-3", 4: "@lg/plans:grid-cols-2 @4xl/plans:grid-cols-4" };

export function BillingPlansPanel({ plans, account, setSub, onBack, open = openExternalLink }: {
  plans: BillingPlans;
  account: BillingAccount;
  setSub?: (sub: { title: string; back: string; onBack: () => void } | null) => void;
  onBack: () => void;
  /** Where the checkout address goes: the system browser. */
  open?: (url: string) => Promise<void>;
}) {
  const current = account.plan && account.plan.status !== "cancelled" ? account.plan : null;
  const [interval, setPeriod] = useState<BillingInterval>(current?.interval ?? "monthly");
  const offered = plans.plans.filter((plan) => plan.id !== current?.id);
  const [chosen, setChosen] = useState<string | null>(() => (offered.find((plan) => plan.popular) ?? offered[0])?.id ?? null);
  const [newsletter, setNewsletter] = useState(false);
  const [busy, setBusy] = useState<BillingProvider | null>(null);
  const [notice, setNotice] = useState<{ tone: "status" | "error"; text: string } | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const backRef = useRef(onBack);
  backRef.current = onBack;
  const title = t("billing.plans.title"), back = t("settings.page.plan");
  useEffect(() => {
    setSub?.({ title, back, onBack: () => backRef.current() });
    return () => setSub?.(null);
  }, [setSub, title, back]);
  useEffect(() => { heading.current?.focus(); }, []);
  const saving = annualSaving(plans.plans);
  /** PayPal first; the card only when the owner switched it on. */
  const methods = BILLING_PROVIDERS.filter((provider) => plans.providers[provider]);

  const pay = async (provider: BillingProvider) => {
    if (!chosen) return;
    setBusy(provider);
    setNotice(null);
    try {
      const { url } = await startCheckout({ plan: chosen, interval, provider, newsletter });
      await open(url);
      setNotice({ tone: "status", text: t("billing.plans.opened") });
    } catch (error) {
      setNotice({ tone: "error", text: t("billing.plans.checkoutFailed", { error: error instanceof Error ? error.message : String(error) }) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div data-billing-plans="" className="@container/plans flex flex-col gap-5">
      <div className="flex flex-col gap-1 px-4">
        {!setSub && (
          <button type="button" data-billing-back="" onClick={onBack}
            className="-ms-1.5 inline-flex h-7 w-fit cursor-pointer items-center gap-0.5 rounded-full pe-2 ps-1 text-[13px] font-medium leading-5 text-ink-secondary hover:bg-ink/[0.05] hover:text-ink">
            <ChevronLeft size={16} aria-hidden="true" className="rtl:-scale-x-100" />{back}
          </button>
        )}
        <h3 ref={heading} tabIndex={-1} className={cn("text-[17px] font-semibold leading-6 tracking-[-0.01em] text-ink outline-none!", setSub && "sr-only")}>{title}</h3>
      </div>
      <div className="flex flex-wrap items-center gap-3 px-4">
        <Segmented label={t("billing.plans.interval")} value={interval} onChange={setPeriod}
          options={[{ value: "monthly", label: t("billing.interval.monthly") }, { value: "annual", label: t("billing.interval.annual") }]} />
        {saving > 0 && <span data-billing-saving="" className="text-[13px] leading-[18px] text-ink-secondary">{t("billing.plans.saving", { percent: saving })}</span>}
      </div>

      {plans.plans.length === 0 ? <p className="px-4 text-[13px] leading-[18px] text-ink-secondary">{t("billing.plans.none")}</p> : (
        <ul aria-label={title} className={cn("grid gap-3", COLUMNS[plans.plans.length] ?? "@lg/plans:grid-cols-3")}>
          {plans.plans.map((plan) => {
            const mine = plan.id === current?.id;
            const selected = plan.id === chosen;
            const nameId = `billing-plan-${plan.id}`;
            return (
              <li key={plan.id} data-billing-plan-card={plan.id} aria-labelledby={nameId}
                className={cn("flex min-w-0 flex-col gap-3 rounded-[12px] border-[0.5px] bg-menu p-4", selected ? "border-ink/40" : plan.popular ? "border-ink/25" : "border-ink/10")}>
                <div className="flex min-h-6 flex-wrap items-center justify-between gap-x-2 gap-y-1">
                  <h4 id={nameId} className="text-[15px] font-medium leading-[22px] text-ink">{plan.name}</h4>
                  {plan.popular && <Tag data-billing-popular="">{t("billing.plans.popular")}</Tag>}
                </div>
                <p className="flex items-baseline gap-1">
                  <span className="text-[28px] font-semibold leading-8 tracking-[-0.02em] tabular-nums text-ink">{billingMoney(planPrice(plan, interval), plans.currency)}</span>
                  <span className="text-[13px] text-ink-tertiary">{t(interval === "annual" ? "billing.plans.perYear" : "billing.plans.perMonth")}</span>
                </p>
                <ul className="flex flex-1 flex-col gap-2">
                  {plan.features.map((feature) => (
                    <li key={feature} className="grid grid-cols-[16px_minmax(0,1fr)] items-start gap-2 text-[13px] leading-[18px] text-ink">
                      <Check size={14} aria-hidden="true" className="mt-0.5 text-ink-tertiary" /><span>{feature}</span>
                    </li>
                  ))}
                </ul>
                {mine
                  ? <p data-billing-mine="" className="grid min-h-8 place-items-center rounded-full bg-ink/[0.04] px-4 text-[13px] text-ink-secondary">{t("billing.plans.current")}</p>
                  : <button type="button" aria-pressed={selected} data-billing-choose={plan.id} className={cn("ui-button ui-button-pill w-full", selected && "ui-button-primary")} onClick={() => setChosen(plan.id)}>
                    {selected ? <><Check size={14} aria-hidden="true" />{t("billing.plans.chosen")}</> : t("billing.plans.choose")}
                  </button>}
              </li>
            );
          })}
        </ul>
      )}

      {(plans.trialCredit || plans.team.monthly > 0) && (
        <p className="flex flex-wrap gap-x-1.5 px-4 text-[13px] leading-[18px] text-ink-secondary">
          {plans.trialCredit && <span>{t("billing.plans.trial", { amount: billingMoney(plans.trialCredit.amount, plans.currency), days: plans.trialCredit.days })}</span>}
          {plans.trialCredit && plans.team.monthly > 0 && <span aria-hidden="true">·</span>}
          {plans.team.monthly > 0 && <span>{t("billing.plans.team", { amount: billingMoney(plans.team.monthly, plans.currency) })}</span>}
        </p>
      )}

      <section aria-labelledby="billing-pay" className="flex flex-col gap-3 px-4">
        <h4 id="billing-pay" className="text-[13px] font-medium leading-[18px] text-ink">{t("billing.plans.payWith")}</h4>
        <label className="flex cursor-pointer items-start gap-2 text-[13px] leading-[18px] text-ink">
          <input type="checkbox" data-billing-newsletter="" checked={newsletter} onChange={(event) => setNewsletter(event.target.checked)} className="mt-px size-4 shrink-0 cursor-pointer accent-accent" />
          <span>{t("billing.plans.newsletter")}</span>
        </label>
        {methods.length === 0
          ? <p data-billing-no-method="" role="status" className="text-[13px] leading-[18px] text-ink-secondary">{t("billing.plans.noMethod")}</p>
          : <div className="flex flex-wrap items-center gap-2">
            {methods.map((provider, index) => (
              <button key={provider} type="button" data-billing-pay={provider} className={cn("ui-button ui-button-pill ui-button-lg inline-flex items-center gap-1", index === 0 && "ui-button-primary")} disabled={!chosen || busy !== null} onClick={() => void pay(provider)}>
                {busy === provider ? t("billing.plans.opening") : t(provider === "paypal" ? "billing.plans.payPaypal" : "billing.plans.payCard")}<ArrowUpRight size={14} aria-hidden="true" />
              </button>
            ))}
          </div>}
        {notice && <p role={notice.tone === "error" ? "alert" : "status"} className={cn("text-[13px] leading-[18px]", notice.tone === "error" ? "text-danger" : "text-ink-secondary")}>{notice.text}</p>}
        <p className="inline-flex items-center gap-1.5 text-[12px] leading-4 text-ink-tertiary"><Lock size={13} aria-hidden="true" />{t("billing.plans.noSharing")}</p>
      </section>
    </div>
  );
}
