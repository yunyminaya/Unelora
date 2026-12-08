import { useState } from "react";
import { Loader2, Plug, Plus, Trash2 } from "lucide-react";

import { api, type InstanceInfo } from "@/state/store";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/cn";
import { ConfirmDialog } from "./ConfirmDialog";
import { KEY_FIELD } from "./keys/KeyRow";
import { sameFields, useStoreDispatch, useStoreSelector } from "@/state/store-select";

const INPUT = cn(KEY_FIELD, "font-sans");

function AguiForm({ onDone }: { onDone: () => void }) {
  const dispatch = useStoreDispatch();
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = Boolean(name.trim() && url.trim());

  const save = async () => {
    if (saving || !ready) return;
    setSaving(true);
    setError(null);
    try {
      const result = await api("/api/instances/agui", {
        method: "POST",
        body: JSON.stringify({ displayName: name.trim(), url: url.trim(), ...(token.trim() ? { token: token.trim() } : {}) }),
      });
      if (Array.isArray(result.instances)) dispatch({ type: "instances", instances: result.instances });
      onDone();
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : t("aguiAgents.failed"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form data-agui-form="" className="flex flex-col gap-2 rounded-xl border border-hairline/50 bg-inset p-3"
      onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <label className="flex flex-col gap-1 text-[12px] font-medium text-ink">
        {t("aguiAgents.name")}
        <input value={name} onChange={(event) => setName(event.target.value)} disabled={saving} maxLength={80} autoFocus
          aria-label={t("aguiAgents.name")} className={INPUT} />
      </label>
      <label className="flex flex-col gap-1 text-[12px] font-medium text-ink">
        {t("aguiAgents.url")}
        <input value={url} onChange={(event) => setUrl(event.target.value)} disabled={saving} maxLength={2000} spellCheck={false}
          placeholder="https://agent.example.com/agui" aria-label={t("aguiAgents.url")} className={cn(INPUT, "font-mono")} />
      </label>
      <label className="flex flex-col gap-1 text-[12px] font-medium text-ink">
        {t("aguiAgents.token")}
        <input type="password" value={token} onChange={(event) => setToken(event.target.value)} disabled={saving} maxLength={4000}
          autoComplete="off" spellCheck={false} aria-label={t("aguiAgents.token")} className={cn(INPUT, "font-mono")} />
      </label>
      <p className="text-[12px] leading-4 text-ink-secondary">{t("aguiAgents.tokenHint")}</p>
      {error && <p role="alert" className="text-[12px] text-danger">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onDone} disabled={saving} className="rounded-lg px-3 py-1.5 text-[12px] text-ink-secondary hover:bg-control disabled:opacity-50">{t("common.cancel")}</button>
        <button type="submit" disabled={saving || !ready} className="flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-[12px] font-semibold text-white hover:brightness-110 disabled:opacity-50">
          {saving && <Loader2 size={13} className="animate-spin" />}{t("aguiAgents.connect")}
        </button>
      </div>
    </form>
  );
}

function AguiRow({ instance }: { instance: InstanceInfo }) {
  const dispatch = useStoreDispatch();
  const [confirming, setConfirming] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const usedBy = useStoreSelector((s) => s.bots.filter((bot) => bot.modelSelection.instanceId === instance.instanceId
    || bot.fallback?.some((candidate) => candidate.instanceId === instance.instanceId)
    || bot.tasks?.some((task) => task.modelSelection?.instanceId === instance.instanceId)).length);
  const remove = async () => {
    setConfirming(false);
    setRemoving(true);
    setError(null);
    try {
      const result = await api(`/api/instances/${encodeURIComponent(instance.instanceId)}`, { method: "DELETE" });
      if (Array.isArray(result.instances)) dispatch({ type: "instances", instances: result.instances });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setRemoving(false);
    }
  };
  return (
    <li data-agui-agent={instance.instanceId} className="px-3 py-2.5">
      <div className="flex min-h-9 items-center gap-3">
        <Plug size={16} className="shrink-0 text-ink-secondary" aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-medium text-ink" title={instance.displayName}>{instance.displayName}</div>
          <div className="truncate text-[11px] text-ink-secondary">{t("aguiAgents.rowSubtitle")}</div>
        </div>
        <button type="button" disabled={removing || usedBy > 0} onClick={() => setConfirming(true)}
          title={usedBy > 0 ? t("accounts.inUse", { count: String(usedBy) }) : t("accounts.remove")}
          aria-label={t("aguiAgents.remove", { name: instance.displayName })}
          className="flex size-8 shrink-0 items-center justify-center rounded-lg text-danger hover:bg-danger/10 disabled:cursor-not-allowed disabled:opacity-50">
          {removing ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
        </button>
      </div>
      {error && <p role="alert" className="mt-1 text-[12px] text-danger">{error}</p>}
      <ConfirmDialog open={confirming} title={t("accounts.removeTitle", { name: instance.displayName })}
        body={t("aguiAgents.removeBody")} confirmLabel={t("accounts.remove")} tone="neutral" pending={removing}
        onCancel={() => setConfirming(false)} onConfirm={() => void remove()} />
    </li>
  );
}

/** Settings → Engines: agents that run elsewhere and speak AG-UI, each usable as a bot's engine. */
export function AguiAgents() {
  const state = useStoreSelector((s) => ({ instances: s.instances }), sameFields);
  const agents = state.instances.filter((instance) => instance.driverKind === "agui");
  const [adding, setAdding] = useState(false);
  return (
    <div data-agui-agents="" className="space-y-2 px-4">
      <div className="text-[13px] leading-[18px] text-ink">{t("aguiAgents.title")}</div>
      <p className="text-[12px] leading-4 text-ink-secondary">{t("aguiAgents.hint")}</p>
      {agents.length > 0 && <ul className="divide-y divide-hairline/40 rounded-xl border border-hairline/50 bg-panel/40">
        {agents.map((instance) => <AguiRow key={instance.instanceId} instance={instance} />)}
      </ul>}
      {adding
        ? <AguiForm onDone={() => setAdding(false)} />
        : <button type="button" onClick={() => setAdding(true)} className="flex min-h-8 w-fit items-center gap-1.5 rounded-lg px-2 py-1.5 text-[13px] font-medium text-ink-secondary outline-none hover:bg-control hover:text-ink focus-visible:ring-2 focus-visible:ring-accent">
          <Plus size={14} />{t("aguiAgents.add")}
        </button>}
    </div>
  );
}
