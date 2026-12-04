import { useEffect, useState } from "react";

import { t } from "@/lib/i18n";
import type { LocaleKey } from "@/locales";
import { api } from "@/state/store";
import { SETTINGS_INPUT, SettingRow, SettingsEmptyRow, SettingsField, SettingsGroup, SettingsRows } from "./SettingsPrimitives";
import { SettingsSkeletonRows } from "./settings/SettingsStates";
import { Select } from "@/components/Select";

type Kind = "shell" | "tool" | "web" | "outbound";
type Effect = "block" | "person" | "ask";
interface TeamRule { id: string; name: string; kind: Kind; pattern: string; effect: Effect; bots: string[]; enabled: boolean }
interface Verdict { effect: Effect; rule: { id: string; name: string } }

const KINDS: Kind[] = ["shell", "web", "tool", "outbound"];
const EFFECTS: Effect[] = ["block", "person", "ask"];
const failure = (cause: unknown) => (cause instanceof Error && cause.message ? cause.message : t("settings.teamRules.error"));
const kindKey = (kind: Kind) => `settings.teamRules.kind.${kind}` as LocaleKey;
const effectKey = (effect: Effect) => `settings.teamRules.effect.${effect}` as LocaleKey;

/** What a person reads for a rule: what it is about, then what happens. */
export function ruleLine(rule: Pick<TeamRule, "kind" | "pattern" | "effect">): string {
  const about = rule.pattern ? `${t(kindKey(rule.kind))}: ${rule.pattern}` : t(kindKey(rule.kind));
  return `${about} → ${t(effectKey(rule.effect))}`;
}

function AddRuleForm({ onAdded }: { onAdded: (rule: TeamRule) => void }) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<Kind>("shell");
  const [pattern, setPattern] = useState("");
  const [effect, setEffect] = useState<Effect>("block");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const { rule } = await api<{ rule: TeamRule }>("/api/team-rules", { method: "POST", body: JSON.stringify({ name: name.trim(), kind, pattern: pattern.trim(), effect }) });
      onAdded(rule);
    } catch (cause) {
      setError(failure(cause));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="flex flex-col gap-3 px-4 py-3" data-testid="team-rule-form">
      <SettingsField label={t("settings.teamRules.name")}>
        <input className={SETTINGS_INPUT} value={name} maxLength={100} onChange={(event) => setName(event.target.value)} />
      </SettingsField>
      <SettingsField label={t("settings.teamRules.about")}>
        <Select className={SETTINGS_INPUT} value={kind} onChange={(event) => setKind(event.target.value as Kind)}>
          {KINDS.map((one) => <option key={one} value={one}>{t(kindKey(one))}</option>)}
        </Select>
      </SettingsField>
      <SettingsField label={t("settings.teamRules.pattern")} hint={t(`settings.teamRules.patternHint.${kind}` as LocaleKey)}>
        <input className={SETTINGS_INPUT} value={pattern} maxLength={300} onChange={(event) => setPattern(event.target.value)} spellCheck={false} />
      </SettingsField>
      <SettingsField label={t("settings.teamRules.then")}>
        <Select className={SETTINGS_INPUT} value={effect} onChange={(event) => setEffect(event.target.value as Effect)}>
          {EFFECTS.map((one) => <option key={one} value={one}>{t(effectKey(one))}</option>)}
        </Select>
      </SettingsField>
      {error && <div role="alert" className="text-[13px] text-danger">{error}</div>}
      <div className="flex justify-end">
        <button type="button" className="ui-button" disabled={saving || !name.trim() || (kind === "tool" && !pattern.trim())} onClick={() => void save()}>{t("settings.teamRules.save")}</button>
      </div>
    </div>
  );
}

function WhatIf() {
  const [text, setText] = useState("");
  const [said, setSaid] = useState<string | null>(null);
  const run = async () => {
    const value = text.trim();
    const body = /^https?:\/\//i.test(value) ? { url: value } : /^[\w.-]+__[\w.-]+$|^[a-z_]+$/.test(value) ? { tool: value } : { command: value };
    try {
      const { verdict } = await api<{ verdict: Verdict | null }>("/api/team-rules/what-if", { method: "POST", body: JSON.stringify(body) });
      setSaid(verdict ? t("settings.teamRules.whatIfRule", { effect: t(effectKey(verdict.effect)), name: verdict.rule.name }) : t("settings.teamRules.whatIfNone"));
    } catch (cause) {
      setSaid(failure(cause));
    }
  };
  return (
    <SettingRow title={t("settings.teamRules.whatIf")} subtitle={t("settings.teamRules.whatIfHint")} message={said ? <span role="status">{said}</span> : undefined}>
      <div className="flex items-center gap-2">
        <input className={SETTINGS_INPUT} value={text} onChange={(event) => { setText(event.target.value); setSaid(null); }} placeholder="git push · https://… · send_email" spellCheck={false} />
        <button type="button" className="ui-button" disabled={!text.trim()} onClick={() => void run()}>{t("settings.teamRules.try")}</button>
      </div>
    </SettingRow>
  );
}

export function TeamRulesSettings() {
  const [rules, setRules] = useState<TeamRule[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void api<{ rules: TeamRule[] }>("/api/team-rules", { signal: controller.signal })
      .then((loaded) => { if (!controller.signal.aborted) setRules(loaded.rules); })
      .catch((cause: unknown) => { if (!controller.signal.aborted) setError(failure(cause)); });
    return () => controller.abort();
  }, []);

  const change = async (rule: TeamRule, next: Partial<TeamRule> | null) => {
    try {
      if (next === null) {
        await api(`/api/team-rules/${rule.id}`, { method: "DELETE" });
        setRules((current) => current?.filter((one) => one.id !== rule.id) ?? null);
      } else {
        const { id: _id, ...fields } = { ...rule, ...next };
        const { rule: saved } = await api<{ rule: TeamRule }>(`/api/team-rules/${rule.id}`, { method: "PUT", body: JSON.stringify(fields) });
        setRules((current) => current?.map((one) => (one.id === saved.id ? saved : one)) ?? null);
      }
    } catch (cause) {
      setError(failure(cause));
    }
  };

  return (
    <SettingsGroup label={t("settings.teamRules.title")} block="team-rules" description={t("settings.teamRules.line")}>
      <SettingsRows>
        {!rules && !error && <SettingsSkeletonRows />}
        {error && <SettingsEmptyRow><span role="alert" className="text-danger">{error}</span></SettingsEmptyRow>}
        {rules?.length === 0 && <SettingsEmptyRow>{t("settings.teamRules.empty")}</SettingsEmptyRow>}
        {rules?.map((rule) => (
          <SettingRow key={rule.id} title={rule.name} subtitle={<span className="break-all">{ruleLine(rule)}{rule.enabled ? "" : ` · ${t("settings.teamRules.off")}`}</span>}>
            <div className="flex items-center gap-2">
              <button type="button" className="ui-button" onClick={() => void change(rule, { enabled: !rule.enabled })}>{t(rule.enabled ? "settings.teamRules.turnOff" : "settings.teamRules.turnOn")}</button>
              <button type="button" className="settings-quiet cursor-pointer" data-danger="" onClick={() => void change(rule, null)}>{t("settings.teamRules.remove")}</button>
            </div>
          </SettingRow>
        ))}
        {rules && <>
          <SettingRow title={t("settings.teamRules.add")} subtitle={t("settings.teamRules.addLine")}>
            <button type="button" className="ui-button" aria-expanded={open} onClick={() => setOpen(!open)}>{t(open ? "common.close" : "settings.teamRules.addButton")}</button>
          </SettingRow>
          {open && <AddRuleForm onAdded={(rule) => { setRules((current) => [...(current ?? []), rule]); setOpen(false); }} />}
          <WhatIf />
        </>}
      </SettingsRows>
    </SettingsGroup>
  );
}
