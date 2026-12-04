import { useEffect, useState } from "react";

import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { api, type Bot } from "@/state/store";
import { SETTINGS_INPUT } from "../SettingsPrimitives";
import { Select } from "@/components/Select";

interface PhoneLine {
  number: string;
  numberSid: string;
  botId: string;
  allowFrom: "anyone" | string[];
  language: string;
  greeting: string;
}
interface PhoneLinesView { connected: boolean; account: string | null; lines: PhoneLine[] }
interface TwilioNumber { sid: string; number: string; name: string; botId: string | null }

const buttonCls = "rounded-lg bg-control px-3 py-1.5 text-[13px] text-ink hover:bg-raised-hover disabled:cursor-not-allowed disabled:opacity-50";

/** The numbers typed one per line or separated by commas; "anyone" when the box is left empty. */

export function phoneLinesView(loaded: unknown): PhoneLinesView | null {
  const view = loaded as Partial<PhoneLinesView> | null;
  return view && typeof view.connected === "boolean" && Array.isArray(view.lines) ? view as PhoneLinesView : null;
}
export function allowedNumbers(text: string): "anyone" | string[] {
  const numbers = text.split(/[\s,;]+/).map((one) => one.replace(/[^\d+]/g, "")).filter(Boolean);
  return numbers.length === 0 ? "anyone" : [...new Set(numbers)];
}

const whoLine = (line: PhoneLine) => (line.allowFrom === "anyone" ? t("phoneLine.anyone") : t("phoneLine.only", { count: line.allowFrom.length }));

/** Owner and admins only: the routes refuse anyone else, and then the card isn't shown. */
export function PhoneLineCard({ bot, className }: { bot: Pick<Bot, "id" | "name">; className?: string }) {
  const [view, setView] = useState<PhoneLinesView | null>(null);
  const [hidden, setHidden] = useState(false);
  const [numbers, setNumbers] = useState<TwilioNumber[] | null>(null);
  const [sid, setSid] = useState("");
  const [token, setToken] = useState("");
  const [choice, setChoice] = useState("");
  const [allow, setAllow] = useState("");
  const [greeting, setGreeting] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api<unknown>("/api/phone-lines").then((loaded) => {
      if (cancelled) return;
      const shown = phoneLinesView(loaded);
      if (shown) setView(shown); else setHidden(true);
    }).catch(() => { if (!cancelled) setHidden(true); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!view?.connected) { setNumbers(null); return; }
    let cancelled = false;
    api<{ numbers?: unknown }>("/api/phone-lines/numbers").then((loaded) => { if (!cancelled) setNumbers(Array.isArray(loaded?.numbers) ? loaded.numbers as TwilioNumber[] : []); })
      .catch((failure: unknown) => { if (!cancelled) setError(failure instanceof Error ? failure.message : t("phoneLine.error")); });
    return () => { cancelled = true; };
  }, [view]);

  const run = async (request: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await request();
      const shown = phoneLinesView(await api<unknown>("/api/phone-lines"));
      if (shown) setView(shown); else setHidden(true);
    } catch (failure) {
      setError(failure instanceof Error && failure.message ? failure.message : t("phoneLine.error"));
    } finally {
      setBusy(false);
    }
  };

  if (hidden || !view) return null;
  const mine = view.lines.filter((line) => line.botId === bot.id);
  const free = (numbers ?? []).filter((one) => one.botId !== bot.id);
  const connect = () => run(async () => {
    await api("/api/phone-lines/account", { method: "PUT", body: JSON.stringify({ sid: sid.trim(), token: token.trim() }) });
    setSid("");
    setToken("");
  });
  const give = () => run(async () => {
    await api(`/api/phone-lines/bots/${bot.id}`, { method: "PUT", body: JSON.stringify({ numberSid: choice, allowFrom: allowedNumbers(allow), greeting: greeting.trim(), language: navigator.language.startsWith("es") ? "es-US" : "en-US" }) });
    setChoice("");
    setAllow("");
    setGreeting("");
  });
  const release = (numberSid: string) => run(() => api(`/api/phone-lines/numbers/${numberSid}`, { method: "DELETE" }));

  return (
    <div className={cn("rounded-xl bg-card p-4", className)} data-testid="phone-line">
      <div className="text-[15px] font-medium text-ink">{t("phoneLine.title")}</div>
      <div className="mt-0.5 text-[13px] text-ink-secondary">{t("phoneLine.hint", { name: bot.name })}</div>

      {!view.connected && (
        <div className="mt-3 flex flex-col gap-2" data-testid="phone-line-connect">
          <input className={SETTINGS_INPUT} placeholder={t("phoneLine.sid")} value={sid} onChange={(event) => setSid(event.target.value)} autoComplete="off" spellCheck={false} />
          <input className={SETTINGS_INPUT} placeholder={t("phoneLine.token")} value={token} onChange={(event) => setToken(event.target.value)} type="password" autoComplete="off" />
          <div className="text-[12px] text-ink-secondary">{t("phoneLine.tokenNote")}</div>
          <div className="flex justify-end">
            <button type="button" className={buttonCls} disabled={busy || !sid.trim() || !token.trim()} onClick={() => void connect()} data-testid="phone-line-connect-button">{t("phoneLine.connect")}</button>
          </div>
        </div>
      )}

      {view.connected && (
        <div className="mt-3 flex flex-col gap-2">
          {mine.map((line) => (
            <div key={line.numberSid} className="flex items-center justify-between gap-3 rounded-lg bg-inset px-3 py-2" data-testid="phone-line-row">
              <div className="min-w-0">
                <div className="font-mono text-[14px] text-ink">{line.number}</div>
                <div className="text-[12px] text-ink-secondary">{whoLine(line)}</div>
              </div>
              <button type="button" className={buttonCls} disabled={busy} onClick={() => void release(line.numberSid)}>{t("phoneLine.release")}</button>
            </div>
          ))}
          {mine.length === 0 && <div className="text-[13px] text-ink-secondary">{t("phoneLine.none", { name: bot.name })}</div>}
          {numbers !== null && free.length === 0 && <div className="text-[12px] text-ink-secondary">{t("phoneLine.noFree")}</div>}
          {free.length > 0 && (
            <div className="flex flex-col gap-2 rounded-lg bg-inset px-3 py-2" data-testid="phone-line-give">
              <Select className={SETTINGS_INPUT} value={choice} onChange={(event) => setChoice(event.target.value)} data-testid="phone-line-choice">
                <option value="">{t("phoneLine.choose")}</option>
                {free.map((one) => <option key={one.sid} value={one.sid}>{one.botId ? t("phoneLine.taken", { number: one.number }) : one.number}</option>)}
              </Select>
              <textarea className={cn(SETTINGS_INPUT, "min-h-[60px]")} placeholder={t("phoneLine.allow")} value={allow} onChange={(event) => setAllow(event.target.value)} />
              <input className={SETTINGS_INPUT} placeholder={t("phoneLine.greeting")} value={greeting} maxLength={300} onChange={(event) => setGreeting(event.target.value)} />
              <div className="flex justify-end">
                <button type="button" className={buttonCls} disabled={busy || !choice} onClick={() => void give()} data-testid="phone-line-give-button">{t("phoneLine.give")}</button>
              </div>
            </div>
          )}
          <div className="flex items-center justify-between text-[12px] text-ink-secondary">
            <span>{t("phoneLine.account", { account: view.account ?? "" })}</span>
            <button type="button" className="underline disabled:opacity-50" disabled={busy} onClick={() => void run(() => api("/api/phone-lines/account", { method: "DELETE" }))}>{t("phoneLine.disconnect")}</button>
          </div>
        </div>
      )}
      {error && <div className="mt-2 text-[13px] text-warning" role="alert">{error}</div>}
    </div>
  );
}
