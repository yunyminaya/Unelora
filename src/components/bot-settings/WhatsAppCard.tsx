import { useEffect, useState } from "react";
import { QRCodeSVG } from "qrcode.react";

import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { api, type Bot } from "@/state/store";
import type { WhatsAppAudienceView } from "../../../shared/whatsapp-audience";
import { WhatsAppAudience } from "./WhatsAppAudience";

type WhatsAppStatus = "off" | "starting" | "scan" | "linked" | "logged_out";
interface WhatsAppView { status: WhatsAppStatus; qr: string | null; account: string | null; audience?: WhatsAppAudienceView | null }

const STATUSES: ReadonlySet<string> = new Set(["off", "starting", "scan", "linked", "logged_out"]);
const REFRESH_MS = 2_000;
const buttonCls = "rounded-lg bg-control px-3 py-1.5 text-[13px] text-ink hover:bg-raised-hover disabled:cursor-not-allowed disabled:opacity-50";

export function whatsappView(loaded: unknown): WhatsAppView | null {
  const view = loaded as Partial<WhatsAppView> | null;
  return view && typeof view.status === "string" && STATUSES.has(view.status) ? view as WhatsAppView : null;
}

const waiting = (view: WhatsAppView | null) => view?.status === "starting" || view?.status === "scan";

/** Owner and admins only: the routes refuse anyone else, and then the card isn't shown. */
export function WhatsAppCard({ bot, className }: { bot: Pick<Bot, "id" | "name">; className?: string }) {
  const [view, setView] = useState<WhatsAppView | null>(null);
  const [hidden, setHidden] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const path = `/api/whatsapp/bots/${bot.id}`;

  useEffect(() => {
    let cancelled = false;
    api<unknown>(path).then((loaded) => {
      if (cancelled) return;
      const shown = whatsappView(loaded);
      if (shown) setView(shown); else setHidden(true);
    }).catch(() => { if (!cancelled) setHidden(true); });
    return () => { cancelled = true; };
  }, [path]);

  const polling = waiting(view);
  useEffect(() => {
    if (!polling) return;
    let cancelled = false;
    const timer = setInterval(() => {
      api<unknown>(path).then((loaded) => { const shown = whatsappView(loaded); if (!cancelled && shown) setView(shown); }).catch(() => {});
    }, REFRESH_MS);
    return () => { cancelled = true; clearInterval(timer); };
  }, [path, polling]);

  const run = async (method: "POST" | "DELETE") => {
    setBusy(true);
    setError(null);
    try {
      const shown = whatsappView(await api<unknown>(path, { method, ...(method === "POST" ? { body: JSON.stringify({ language: navigator.language.slice(0, 2).toLowerCase() }) } : {}) }));
      if (shown) setView(shown);
    } catch (failure) {
      setError(failure instanceof Error && failure.message ? failure.message : t("whatsapp.error"));
    } finally {
      setBusy(false);
    }
  };

  if (hidden || !view) return null;
  return (
    <div className={cn("rounded-xl bg-card p-4", className)} data-testid="whatsapp-link">
      <div className="text-[15px] font-medium text-ink">{t("whatsapp.title")}</div>
      <div className="mt-0.5 text-[13px] text-ink-secondary">{t("whatsapp.hint", { name: bot.name })}</div>

      {(view.status === "off" || view.status === "logged_out") && (
        <div className="mt-3 flex flex-col gap-2" data-testid="whatsapp-start">
          {view.status === "logged_out" && <div className="text-[13px] text-warning">{t("whatsapp.loggedOut", { name: bot.name })}</div>}
          <div className="text-[12px] text-ink-secondary">{t("whatsapp.risk")}</div>
          <div className="flex justify-end">
            <button type="button" className={buttonCls} disabled={busy} onClick={() => void run("POST")} data-testid="whatsapp-link-button">
              {view.status === "logged_out" ? t("whatsapp.linkAgain") : t("whatsapp.link")}
            </button>
          </div>
        </div>
      )}

      {view.status === "starting" && <div className="mt-3 text-[13px] text-ink-secondary" data-testid="whatsapp-starting">{t("whatsapp.starting")}</div>}

      {view.status === "scan" && view.qr && (
        <div className="mt-3 flex flex-col items-center gap-3" data-testid="whatsapp-scan">
          <div className="rounded-lg bg-white p-3">
            <QRCodeSVG value={view.qr} size={208} level="L" aria-label={t("whatsapp.scan")} />
          </div>
          <div className="max-w-[320px] text-center text-[13px] text-ink-secondary">{t("whatsapp.scan")}</div>
          <button type="button" className="text-[12px] text-ink-secondary underline disabled:opacity-50" disabled={busy} onClick={() => void run("DELETE")}>{t("whatsapp.cancel")}</button>
        </div>
      )}

      {view.status === "linked" && (
        <div className="mt-3 flex flex-col gap-2" data-testid="whatsapp-linked">
          <div className="rounded-lg bg-inset px-3 py-2">
            <div className="text-[14px] text-ink">{view.account ? t("whatsapp.linked", { account: view.account }) : t("whatsapp.linkedNoNumber")}</div>
            <div className="mt-0.5 text-[12px] text-ink-secondary">{t(view.audience?.mode === "list" ? "whatsapp.useList" : "whatsapp.use", { name: bot.name })}</div>
          </div>
          {view.audience && (
            <WhatsAppAudience botId={bot.id} botName={bot.name} audience={view.audience}
              onView={(loaded) => { const shown = whatsappView(loaded); if (shown) setView(shown); }} />
          )}
          <div className="flex justify-end">
            <button type="button" className={buttonCls} disabled={busy} onClick={() => void run("DELETE")} data-testid="whatsapp-unlink">{t("whatsapp.unlink")}</button>
          </div>
        </div>
      )}
      {error && <div className="mt-2 text-[13px] text-warning" role="alert">{error}</div>}
    </div>
  );
}
