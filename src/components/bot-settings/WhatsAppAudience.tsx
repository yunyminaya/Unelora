import { useState } from "react";

import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { api } from "@/state/store";
import { audienceLabel, parseAudienceNumbers, type WhatsAppAudienceMode, type WhatsAppAudienceView } from "../../../shared/whatsapp-audience";
import { Segmented, SETTINGS_INPUT } from "../SettingsPrimitives";

const buttonCls = "rounded-lg bg-control px-3 py-1.5 text-[13px] text-ink hover:bg-raised-hover disabled:cursor-not-allowed disabled:opacity-50";
const smallButtonCls = "rounded-lg bg-control px-2 py-1 text-[12px] text-ink hover:bg-raised-hover disabled:cursor-not-allowed disabled:opacity-50";
const listCls = cn(SETTINGS_INPUT, "h-auto min-h-[72px] resize-y py-1.5 font-mono");

const lines = (entries: readonly string[]) => entries.map((entry) => (entry.endsWith("@lid") ? entry : `+${entry}`)).join("\n");
const split = (text: string) => text.split(/\n/).map((one) => one.trim()).filter(Boolean);

/** Who a linked WhatsApp number answers: the owner's customers or everyone, never the personal numbers, and who wrote unanswered. */
export function WhatsAppAudience({ botId, botName, audience, onView }: {
  botId: string;
  botName: string;
  audience: WhatsAppAudienceView;
  onView: (loaded: unknown) => void;
}) {
  const [mode, setMode] = useState<WhatsAppAudienceMode>(audience.mode);
  const [customers, setCustomers] = useState(lines(audience.customers));
  const [never, setNever] = useState(lines(audience.never));
  const [note, setNote] = useState(audience.note);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; warning: boolean } | null>(null);
  const path = `/api/whatsapp/bots/${botId}`;

  const send = async (to: string, method: "PUT" | "POST", body: unknown, done?: string) => {
    setBusy(true);
    setMessage(null);
    try {
      const loaded = await api<{ audience?: WhatsAppAudienceView | null }>(to, { method, body: JSON.stringify(body) });
      onView(loaded);
      if (loaded?.audience) { setCustomers(lines(loaded.audience.customers)); setNever(lines(loaded.audience.never)); }
      if (done) setMessage({ text: done, warning: false });
    } catch (failure) {
      setMessage({ text: failure instanceof Error && failure.message ? failure.message : t("whatsapp.error"), warning: true });
    } finally {
      setBusy(false);
    }
  };

  const save = () => send(`${path}/audience`, "PUT", { mode, customers: split(customers), never: split(never), note }, t("whatsapp.audience.saved"));

  const importFile = async (file: File | undefined) => {
    if (!file) return;
    const { numbers, skipped } = parseAudienceNumbers(await file.text());
    const known = new Set(split(customers));
    const added = numbers.map((entry) => (entry.endsWith("@lid") ? entry : `+${entry}`)).filter((one) => !known.has(one));
    setCustomers([...known, ...added].join("\n"));
    const parts = [t("whatsapp.audience.imported", { count: added.length })];
    if (skipped > 0) parts.push(t("whatsapp.audience.skipped", { count: skipped }));
    setMessage({ text: parts.join(" "), warning: skipped > 0 });
  };

  return (
    <div className="flex flex-col gap-3 rounded-lg bg-inset px-3 py-3" data-testid="whatsapp-audience">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-[14px] font-medium text-ink">{t("whatsapp.audience.title")}</div>
        <Segmented<WhatsAppAudienceMode> label={t("whatsapp.audience.title")} value={mode} onChange={setMode} disabled={busy}
          options={[{ value: "list", label: t("whatsapp.audience.list") }, { value: "everyone", label: t("whatsapp.audience.everyone") }]} />
      </div>
      <div className="text-[12px] text-ink-secondary" data-testid="whatsapp-audience-why">{t("whatsapp.audience.why", { name: botName })}</div>

      {mode === "list" && (
        <label className="flex flex-col gap-1">
          <span className="text-[13px] text-ink">{t("whatsapp.audience.customers")}</span>
          <textarea className={listCls} value={customers} onChange={(event) => setCustomers(event.target.value)} disabled={busy} data-testid="whatsapp-customers" />
          <span className="text-[12px] text-ink-secondary">{t("whatsapp.audience.customersHint")}</span>
          <span className="flex flex-wrap items-center gap-2">
            <label className={cn(smallButtonCls, "cursor-pointer")}>
              {t("whatsapp.audience.import")}
              <input type="file" accept=".csv,.vcf,.txt,text/csv,text/vcard,text/plain" className="hidden" disabled={busy} data-testid="whatsapp-import"
                onChange={(event) => { void importFile(event.target.files?.[0]); event.target.value = ""; }} />
            </label>
            <span className="text-[12px] text-ink-secondary">{t("whatsapp.audience.importHint")}</span>
          </span>
        </label>
      )}

      <label className="flex flex-col gap-1">
        <span className="text-[13px] text-ink">{t("whatsapp.audience.never")}</span>
        <textarea className={listCls} value={never} onChange={(event) => setNever(event.target.value)} disabled={busy} data-testid="whatsapp-never" />
        <span className="text-[12px] text-ink-secondary">{t("whatsapp.audience.neverHint", { name: botName })}</span>
      </label>

      {mode === "list" && (
        <label className="flex flex-col gap-1">
          <span className="text-[13px] text-ink">{t("whatsapp.audience.note")}</span>
          <input className={SETTINGS_INPUT} value={note} maxLength={500} onChange={(event) => setNote(event.target.value)} disabled={busy} data-testid="whatsapp-note" />
          <span className="text-[12px] text-ink-secondary">{t("whatsapp.audience.noteHint")}</span>
        </label>
      )}

      <div className="flex items-center justify-end gap-3">
        {message && <span className={cn("text-[12px]", message.warning ? "text-warning" : "text-ink-secondary")} role={message.warning ? "alert" : "status"}>{message.text}</span>}
        <button type="button" className={buttonCls} disabled={busy} onClick={() => void save()} data-testid="whatsapp-audience-save">{t("whatsapp.audience.save")}</button>
      </div>

      {audience.pending.length > 0 && (
        <div className="flex flex-col gap-2 border-t border-ink/10 pt-3" data-testid="whatsapp-pending">
          <div>
            <div className="text-[13px] font-medium text-ink">{t("whatsapp.audience.pending")}</div>
            <div className="text-[12px] text-ink-secondary">{t("whatsapp.audience.pendingHint", { name: botName })}</div>
          </div>
          {audience.pending.map((one) => (
            <div key={one.chat} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-card px-3 py-2" data-testid="whatsapp-pending-row">
              <div className="min-w-0 flex-1">
                <div className="font-mono text-[13px] text-ink">{audienceLabel(one.number ?? one.chat)}{one.count > 1 ? ` · ${one.count}` : ""}</div>
                {one.preview && <div className="truncate text-[12px] text-ink-secondary">{one.preview}</div>}
              </div>
              <div className="flex gap-1.5">
                <button type="button" className={smallButtonCls} disabled={busy} onClick={() => void send(`${path}/pending`, "POST", { chat: one.chat, action: "customer" })} data-testid="whatsapp-pending-customer">{t("whatsapp.audience.isCustomer")}</button>
                <button type="button" className={smallButtonCls} disabled={busy} onClick={() => void send(`${path}/pending`, "POST", { chat: one.chat, action: "never" })} data-testid="whatsapp-pending-never">{t("whatsapp.audience.neverButton")}</button>
                <button type="button" className={smallButtonCls} disabled={busy} onClick={() => void send(`${path}/pending`, "POST", { chat: one.chat, action: "dismiss" })} data-testid="whatsapp-pending-dismiss">{t("whatsapp.audience.dismiss")}</button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
