import { useEffect, useState } from "react";

import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { api, type Bot } from "@/state/store";
import { SETTINGS_INPUT } from "../SettingsPrimitives";

type TelegramStatus = "off" | "linked" | "refused";
interface TelegramView { status: TelegramStatus; username: string | null }

const STATUSES: ReadonlySet<string> = new Set(["off", "linked", "refused"]);
const buttonCls = "rounded-lg bg-control px-3 py-1.5 text-[13px] text-ink hover:bg-raised-hover disabled:cursor-not-allowed disabled:opacity-50";

export function telegramView(loaded: unknown): TelegramView | null {
  const view = loaded as Partial<TelegramView> | null;
  return view && typeof view.status === "string" && STATUSES.has(view.status) ? view as TelegramView : null;
}

/** Owner and admins only: the routes refuse anyone else, and then the card isn't shown. */
export function TelegramCard({ bot, className }: { bot: Pick<Bot, "id" | "name">; className?: string }) {
  const [view, setView] = useState<TelegramView | null>(null);
  const [hidden, setHidden] = useState(false);
  const [busy, setBusy] = useState(false);
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const path = `/api/telegram/bots/${bot.id}`;

  useEffect(() => {
    let cancelled = false;
    api<unknown>(path).then((loaded) => {
      if (cancelled) return;
      const shown = telegramView(loaded);
      if (shown) setView(shown); else setHidden(true);
    }).catch(() => { if (!cancelled) setHidden(true); });
    return () => { cancelled = true; };
  }, [path]);

  const run = async (method: "POST" | "DELETE") => {
    setBusy(true);
    setError(null);
    try {
      const body = method === "POST" ? { body: JSON.stringify({ token: token.trim(), language: navigator.language.slice(0, 2).toLowerCase() }) } : {};
      const shown = telegramView(await api<unknown>(path, { method, ...body }));
      if (shown) { setView(shown); setToken(""); }
    } catch (failure) {
      setError(failure instanceof Error && failure.message ? failure.message : t("telegram.error"));
    } finally {
      setBusy(false);
    }
  };

  if (hidden || !view) return null;
  return (
    <div className={cn("rounded-xl bg-card p-4", className)} data-testid="telegram-link">
      <div className="text-[15px] font-medium text-ink">{t("telegram.title")}</div>
      <div className="mt-0.5 text-[13px] text-ink-secondary">{t("telegram.hint", { name: bot.name })}</div>

      {view.status !== "linked" && (
        <div className="mt-3 flex flex-col gap-2" data-testid="telegram-start">
          {view.status === "refused" && <div className="text-[13px] text-warning">{t("telegram.refused", { name: bot.name })}</div>}
          <div className="text-[12px] text-ink-secondary">{t("telegram.how")}</div>
          <input
            className={SETTINGS_INPUT}
            placeholder={t("telegram.token")}
            aria-label={t("telegram.token")}
            value={token}
            onChange={(event) => setToken(event.target.value)}
            type="password"
            autoComplete="off"
            spellCheck={false}
            data-testid="telegram-token"
          />
          <div className="flex justify-end">
            <button type="button" className={buttonCls} disabled={busy || !token.trim()} onClick={() => void run("POST")} data-testid="telegram-link-button">{t("telegram.link")}</button>
          </div>
        </div>
      )}

      {view.status === "linked" && (
        <div className="mt-3 flex flex-col gap-2" data-testid="telegram-linked">
          <div className="rounded-lg bg-inset px-3 py-2">
            <div className="text-[14px] text-ink">{view.username ? t("telegram.linked", { username: `@${view.username}` }) : t("telegram.linkedNoName")}</div>
            <div className="mt-0.5 text-[12px] text-ink-secondary">{t("telegram.use", { name: bot.name })}</div>
          </div>
          <div className="flex justify-end">
            <button type="button" className={buttonCls} disabled={busy} onClick={() => void run("DELETE")} data-testid="telegram-unlink">{t("telegram.unlink")}</button>
          </div>
        </div>
      )}
      {error && <div className="mt-2 text-[13px] text-warning" role="alert">{error}</div>}
    </div>
  );
}
