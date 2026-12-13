import { useEffect, useState } from "react";
import { api } from "@/state/store";
import { t } from "@/lib/i18n";
import { copyText } from "@/lib/copy-text";
import { ConfirmDialog } from "./ConfirmDialog";
import { SETTINGS_INPUT, SettingRow, SettingsEmptyRow, SettingsField, SettingsGroup, SettingsRows, Switch } from "./SettingsPrimitives";
import { SettingsSkeletonRows } from "./settings/SettingsStates";

/** One link of this server's coordinator to another of the owner's servers (server/server-links.ts): never its key. */
interface ServerLink { id: string; group: string; name: string; createdAt: number }

interface GroupsView { links: ServerLink[]; encryptedOnly: boolean; reachable: boolean; coordinator: string | null }

const failure = (cause: unknown) => (cause instanceof Error && cause.message ? cause.message : t("settings.serverGroups.failed"));

function groupsView(value: unknown): GroupsView | null {
  const view = value as Partial<GroupsView> | null | undefined;
  return view && Array.isArray(view.links) ? view as GroupsView : null;
}

function OpenGroupForm({ onDone }: { onDone: () => void }) {
  const [group, setGroup] = useState("");
  const [name, setName] = useState("");
  const [code, setCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const make = async () => {
    if (busy || !group.trim() || !name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const made = await api<{ code: string }>("/api/server-links/invite", { method: "POST", body: JSON.stringify({ group: group.trim(), name: name.trim() }) });
      setCode(made.code);
    } catch (cause) {
      setError(failure(cause));
    } finally {
      setBusy(false);
    }
  };
  if (code) {
    return (
      <div className="flex flex-col gap-2 px-4 pb-4 pt-3">
        <SettingsField label={t("settings.serverGroups.code")} hint={t("settings.serverGroups.codeHint")}>
          <textarea readOnly value={code} rows={3} spellCheck={false} className={`${SETTINGS_INPUT} h-auto font-mono text-[12px]`}
            aria-label={t("settings.serverGroups.code")} onFocus={(event) => event.target.select()} />
        </SettingsField>
        <div className="flex justify-end gap-2">
          <button type="button" className="ui-button" onClick={() => { void copyText(code).then((result) => setCopied(result === "copied")); }}>
            {t(copied ? "settings.serverGroups.copied" : "common.copy")}
          </button>
          <button type="button" className="ui-button ui-button-primary rounded-full" onClick={onDone}>{t("common.close")}</button>
        </div>
      </div>
    );
  }
  return (
    <form onSubmit={(event) => { event.preventDefault(); void make(); }} className="flex flex-col gap-2 px-4 pb-4 pt-3">
      <SettingsField label={t("settings.serverGroups.group")}>
        <input value={group} onChange={(event) => setGroup(event.target.value)} maxLength={60} autoFocus disabled={busy}
          className={SETTINGS_INPUT} aria-label={t("settings.serverGroups.group")} />
      </SettingsField>
      <SettingsField label={t("settings.serverGroups.thisServer")}
        hint={error ? <span role="alert" className="text-danger">{error}</span> : t("settings.serverGroups.thisServerHint")}>
        <input value={name} onChange={(event) => setName(event.target.value)} maxLength={60} disabled={busy}
          className={SETTINGS_INPUT} aria-label={t("settings.serverGroups.thisServer")} />
      </SettingsField>
      <div className="flex justify-end">
        <button type="submit" disabled={busy || !group.trim() || !name.trim()} className="ui-button ui-button-md ui-button-primary rounded-full">
          {t("settings.serverGroups.makeCode")}
        </button>
      </div>
    </form>
  );
}

function JoinGroupForm({ onJoined }: { onJoined: (link: ServerLink) => void }) {
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const join = async () => {
    if (busy || !code.trim() || !name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const { link } = await api<{ link: ServerLink }>("/api/server-links/join", { method: "POST", body: JSON.stringify({ code: code.trim(), name: name.trim() }) });
      onJoined(link);
    } catch (cause) {
      setError(failure(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(event) => { event.preventDefault(); void join(); }} className="flex flex-col gap-2 px-4 pb-4 pt-3">
      <SettingsField label={t("settings.serverGroups.code")}>
        <textarea value={code} onChange={(event) => setCode(event.target.value)} rows={3} spellCheck={false} autoComplete="off" autoFocus disabled={busy}
          className={`${SETTINGS_INPUT} h-auto font-mono text-[12px]`} aria-label={t("settings.serverGroups.code")} placeholder="unelora-group:…" />
      </SettingsField>
      <SettingsField label={t("settings.serverGroups.thisServer")}
        hint={error ? <span role="alert" className="text-danger">{error}</span> : t("settings.serverGroups.thisServerHint")}>
        <input value={name} onChange={(event) => setName(event.target.value)} maxLength={60} disabled={busy}
          className={SETTINGS_INPUT} aria-label={t("settings.serverGroups.thisServer")} />
      </SettingsField>
      <div className="flex justify-end">
        <button type="submit" disabled={busy || !code.trim() || !name.trim()} className="ui-button ui-button-md ui-button-primary rounded-full">
          {t("settings.serverGroups.joinButton")}
        </button>
      </div>
    </form>
  );
}

function LinkRow({ link, onRemoved }: { link: ServerLink; onRemoved: (id: string) => void }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const leave = async () => {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/server-links/${encodeURIComponent(link.id)}`, { method: "DELETE" });
      onRemoved(link.id);
    } catch (cause) {
      setConfirming(false);
      setError(failure(cause));
      setBusy(false);
    }
  };
  return (
    <>
      <SettingRow title={link.group} subtitle={t("settings.serverGroups.linkSubtitle", { name: link.name })}
        message={error ? <span role="alert" className="text-danger">{error}</span> : undefined}>
        <button type="button" className="settings-quiet cursor-pointer" data-danger="" disabled={busy}
          aria-label={t("settings.serverGroups.leaveNamed", { group: link.group, name: link.name })} onClick={() => setConfirming(true)}>
          {t("settings.serverGroups.leave")}
        </button>
      </SettingRow>
      <ConfirmDialog open={confirming} title={t("settings.serverGroups.leaveTitle", { group: link.group, name: link.name })}
        body={t("settings.serverGroups.leaveBody")} confirmLabel={t("settings.serverGroups.leave")} pending={busy}
        onCancel={() => setConfirming(false)} onConfirm={() => void leave()} />
    </>
  );
}

/** Settings → Advanced: join this server's coordinator with another of the owner's servers, and the only-encrypted
 * switch. Admin only, as the routes are. */
export function ServerGroupsSettings() {
  const [view, setView] = useState<GroupsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<"open" | "join" | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [switching, setSwitching] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      try {
        const loaded = groupsView(await api<GroupsView>("/api/server-links", { signal: controller.signal }));
        if (controller.signal.aborted) return;
        if (loaded) setView(loaded);
        else setError(t("settings.serverGroups.failed"));
      } catch (cause) {
        if (!controller.signal.aborted) setError(failure(cause));
      }
    };
    void load();
    return () => controller.abort();
  }, [attempt]);

  const setEncryptedOnly = async (on: boolean) => {
    setSwitching(true);
    setNotice(null);
    try {
      const next = groupsView(await api<GroupsView>("/api/server-links/encrypted-only", { method: "POST", body: JSON.stringify({ on }) }));
      if (next) setView(next);
      else setNotice(t("settings.serverGroups.failed"));
    } catch (cause) {
      setNotice(failure(cause));
    } finally {
      setSwitching(false);
    }
  };

  return (
    <SettingsGroup label={t("settings.serverGroups.title")} block="server-groups" description={t("settings.serverGroups.line")}>
      <SettingsRows>
        {!view && !error && <SettingsSkeletonRows />}
        {error && <SettingsEmptyRow>
          <span className="flex items-center justify-between gap-3">
            <span role="alert" className="text-danger">{error}</span>
            <button type="button" className="ui-button" onClick={() => { setError(null); setAttempt((count) => count + 1); }}>{t("common.tryAgain")}</button>
          </span>
        </SettingsEmptyRow>}
        {view && <>
          {(view.links ?? []).length === 0 && <SettingsEmptyRow>{t("settings.serverGroups.empty")}</SettingsEmptyRow>}
          {(view.links ?? []).map((link) => <LinkRow key={link.id} link={link}
            onRemoved={(id) => setView((current) => current && { ...current, links: current.links.filter((one) => one.id !== id) })} />)}
          {!view.reachable && <SettingsEmptyRow>{t("settings.serverGroups.notReachable")}</SettingsEmptyRow>}
          <SettingRow title={t("settings.serverGroups.open")} subtitle={t("settings.serverGroups.openLine")}>
            <button type="button" className="ui-button" aria-expanded={open === "open"} disabled={!view.reachable} onClick={() => { setOpen(open === "open" ? null : "open"); setNotice(null); }}>
              {t(open === "open" ? "common.close" : "settings.serverGroups.openButton")}
            </button>
          </SettingRow>
          {open === "open" && <OpenGroupForm onDone={() => { setOpen(null); setAttempt((count) => count + 1); }} />}
          <SettingRow title={t("settings.serverGroups.join")} subtitle={t("settings.serverGroups.joinLine")}>
            <button type="button" className="ui-button" aria-expanded={open === "join"} disabled={!view.reachable} onClick={() => { setOpen(open === "join" ? null : "join"); setNotice(null); }}>
              {t(open === "join" ? "common.close" : "settings.serverGroups.joinButton")}
            </button>
          </SettingRow>
          {open === "join" && <JoinGroupForm onJoined={(link) => {
            setView((current) => current && { ...current, links: [...current.links, link] });
            setOpen(null);
            setNotice(t("settings.serverGroups.joined", { group: link.group, name: link.name }));
          }} />}
          <SettingRow title={t("settings.serverGroups.encryptedOnly")} subtitle={t("settings.serverGroups.encryptedOnlyLine")}>
            <Switch checked={view.encryptedOnly} disabled={switching} aria-label={t("settings.serverGroups.encryptedOnly")}
              onClick={() => void setEncryptedOnly(!view.encryptedOnly)} />
          </SettingRow>
          {open === null && notice && <SettingsEmptyRow><span role="status">{notice}</span></SettingsEmptyRow>}
        </>}
      </SettingsRows>
    </SettingsGroup>
  );
}
