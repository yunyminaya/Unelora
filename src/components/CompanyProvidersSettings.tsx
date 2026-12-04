import { useEffect, useState } from "react";

import { copyText } from "@/lib/copy-text";
import { t } from "@/lib/i18n";
import { api } from "@/state/store";
import { SETTINGS_INPUT, SettingRow, SettingsEmptyRow, SettingsField, SettingsGroup, SettingsRows } from "./SettingsPrimitives";
import { SettingsSkeletonRows } from "./settings/SettingsStates";
import { Select } from "@/components/Select";

interface Provider { id: string; name: string; protocol: "oidc" | "saml"; domains: string[]; issuer?: string; entryPoint?: string; spEntityId?: string; acsUrl?: string }

const failure = (cause: unknown) => (cause instanceof Error && cause.message ? cause.message : t("settings.companySignIn.error"));

/** Domains typed with commas, spaces or new lines, without any "@" or address in front. */
export function domainsOf(text: string): string[] {
  return [...new Set(text.split(/[\s,;]+/).map((one) => one.trim().toLowerCase().replace(/^.*@/, "")).filter(Boolean))];
}

function AddProviderForm({ samlReady, onAdded }: { samlReady: boolean; onAdded: (provider: Provider) => void }) {
  const [protocol, setProtocol] = useState<"oidc" | "saml">("oidc");
  const [name, setName] = useState("");
  const [domains, setDomains] = useState("");
  const [issuer, setIssuer] = useState("");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [entryPoint, setEntryPoint] = useState("");
  const [certificate, setCertificate] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setSaving(true);
    setError(null);
    const common = { name: name.trim(), domains: domainsOf(domains) };
    const body = protocol === "oidc" ? { ...common, protocol, issuer: issuer.trim(), clientId: clientId.trim(), clientSecret: clientSecret.trim() } : { ...common, protocol, entryPoint: entryPoint.trim(), certificate };
    try {
      const { provider } = await api<{ provider: Provider }>("/api/company-providers", { method: "POST", body: JSON.stringify(body) });
      onAdded(provider);
    } catch (cause) {
      setError(failure(cause));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="flex flex-col gap-3 px-4 py-3" data-testid="company-provider-form">
      <SettingsField label={t("settings.companySignIn.protocol")}>
        <Select className={SETTINGS_INPUT} value={protocol} onChange={(event) => setProtocol(event.target.value as "oidc" | "saml")}>
          <option value="oidc">OpenID Connect</option>
          <option value="saml" disabled={!samlReady}>SAML{samlReady ? "" : ` (${t("settings.companySignIn.needsHttps")})`}</option>
        </Select>
      </SettingsField>
      <SettingsField label={t("settings.companySignIn.name")}>
        <input className={SETTINGS_INPUT} value={name} maxLength={40} placeholder="Okta, Microsoft…" onChange={(event) => setName(event.target.value)} />
      </SettingsField>
      <SettingsField label={t("settings.companySignIn.domains")} hint={t("settings.companySignIn.domainsHint")}>
        <input className={SETTINGS_INPUT} value={domains} placeholder="acme.com" onChange={(event) => setDomains(event.target.value)} spellCheck={false} />
      </SettingsField>
      {protocol === "oidc" ? <>
        <SettingsField label={t("settings.companySignIn.issuer")}>
          <input className={SETTINGS_INPUT} value={issuer} placeholder="https://acme.okta.com" onChange={(event) => setIssuer(event.target.value)} spellCheck={false} />
        </SettingsField>
        <SettingsField label={t("settings.companySignIn.clientId")}>
          <input className={SETTINGS_INPUT} value={clientId} onChange={(event) => setClientId(event.target.value)} spellCheck={false} autoComplete="off" />
        </SettingsField>
        <SettingsField label={t("settings.companySignIn.clientSecret")} hint={t("settings.companySignIn.secretHint")}>
          <input className={SETTINGS_INPUT} type="password" value={clientSecret} onChange={(event) => setClientSecret(event.target.value)} autoComplete="off" />
        </SettingsField>
      </> : <>
        <SettingsField label={t("settings.companySignIn.entryPoint")}>
          <input className={SETTINGS_INPUT} value={entryPoint} placeholder="https://idp.acme.com/sso/saml" onChange={(event) => setEntryPoint(event.target.value)} spellCheck={false} />
        </SettingsField>
        <SettingsField label={t("settings.companySignIn.certificate")}>
          <textarea className={`${SETTINGS_INPUT} h-24 py-1 font-mono text-[11px]`} value={certificate} onChange={(event) => setCertificate(event.target.value)} spellCheck={false} />
        </SettingsField>
      </>}
      {error && <div role="alert" className="text-[13px] text-danger">{error}</div>}
      <div className="flex justify-end">
        <button type="button" className="ui-button" disabled={saving || !name.trim() || domainsOf(domains).length === 0} onClick={() => void save()}>{t("settings.companySignIn.save")}</button>
      </div>
    </div>
  );
}

export function CompanyProvidersSettings() {
  const [providers, setProviders] = useState<Provider[] | null>(null);
  const [samlReady, setSamlReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void api<{ providers: Provider[]; samlReady: boolean }>("/api/company-providers", { signal: controller.signal })
      .then((loaded) => { if (!controller.signal.aborted) { setProviders(loaded.providers); setSamlReady(loaded.samlReady); } })
      .catch((cause: unknown) => { if (!controller.signal.aborted) setError(failure(cause)); });
    return () => controller.abort();
  }, []);

  const remove = async (id: string) => {
    try {
      await api(`/api/company-providers/${id}`, { method: "DELETE" });
      setProviders((current) => current?.filter((one) => one.id !== id) ?? null);
    } catch (cause) {
      setError(failure(cause));
    }
  };

  return (
    <SettingsGroup label={t("settings.companySignIn.title")} block="company-sign-in" description={t("settings.companySignIn.line")}>
      <SettingsRows>
        {!providers && !error && <SettingsSkeletonRows />}
        {error && <SettingsEmptyRow><span role="alert" className="text-danger">{error}</span></SettingsEmptyRow>}
        {providers?.length === 0 && <SettingsEmptyRow>{t("settings.companySignIn.empty")}</SettingsEmptyRow>}
        {providers?.map((provider) => (
          <SettingRow key={provider.id} title={`${provider.name} · ${provider.protocol === "saml" ? "SAML" : "OpenID Connect"}`}
            subtitle={<span className="break-all">{provider.domains.join(", ")}{provider.acsUrl ? ` · ${t("settings.companySignIn.acs")}: ${provider.acsUrl}` : ""}</span>}>
            <div className="flex items-center gap-2">
              {provider.spEntityId && <button type="button" className="ui-button" onClick={() => void copyText(provider.spEntityId!)}>{t("settings.companySignIn.copyMetadata")}</button>}
              <button type="button" className="settings-quiet cursor-pointer" data-danger="" onClick={() => void remove(provider.id)}>{t("settings.companySignIn.remove")}</button>
            </div>
          </SettingRow>
        ))}
        {providers && <>
          <SettingRow title={t("settings.companySignIn.add")} subtitle={t("settings.companySignIn.addLine")}>
            <button type="button" className="ui-button" aria-expanded={open} onClick={() => setOpen(!open)}>{t(open ? "common.close" : "settings.companySignIn.addButton")}</button>
          </SettingRow>
          {open && <AddProviderForm samlReady={samlReady} onAdded={(provider) => { setProviders((current) => [...(current ?? []), provider]); setOpen(false); }} />}
        </>}
      </SettingsRows>
    </SettingsGroup>
  );
}
