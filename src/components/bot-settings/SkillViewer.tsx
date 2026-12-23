import { useEffect, useRef, useState, type ReactNode } from "react";

import { intlLocale, t } from "@/lib/i18n";
import { Select } from "../Select";
import { useBotEditor } from "./BotEditorContext";
import type { ManagedSkill } from "./SkillsSection";

interface SkillVersionRow { id: string; savedAt: number; text: string }

interface SkillViewerDeps {
  working: string;
  setWorking: (name: string) => void;
  error: string;
  setError: (message: string) => void;
  refresh: () => Promise<unknown>;
}

/** A skill's full text, with the earlier versions of one the bot wrote and a way back to each. */
export function useSkillViewer(botId: string, { working, setWorking, error, setError, refresh }: SkillViewerDeps): { view: (skill: ManagedSkill) => Promise<void>; viewer: ReactNode } {
  const { request: api } = useBotEditor();
  const [viewing, setViewing] = useState<{ name: string; text: string; versions: SkillVersionRow[]; shown?: string } | null>(null);
  const skillDialogRef = useRef<HTMLDivElement>(null);
  const skillDialogOpen = Boolean(viewing);

  useEffect(() => {
    if (!skillDialogOpen) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = skillDialogRef.current;
    const parentDialog = dialog?.parentElement?.closest<HTMLElement>('[role="dialog"]');
    dialog?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        if (!working) setViewing(null);
      }
      if (event.key !== "Tab" || !dialog) return;
      const controls = dialog.querySelectorAll<HTMLElement>('button:not([disabled]), [tabindex="0"]');
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (!first || !last) return;
      if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (previousFocus && previousFocus !== document.body && previousFocus.isConnected) previousFocus.focus();
      else parentDialog?.focus();
    };
  }, [skillDialogOpen, working]);

  useEffect(() => {
    setViewing(null);
  }, [botId]);

  const view = async (skill: ManagedSkill) => {
    setError("");
    try {
      const result = skill.origin === "library"
        ? ((await api(`/api/skills-library/${encodeURIComponent(skill.name)}`)) as { text?: string })
        : ((await api(`/api/bots/${botId}/skills/${encodeURIComponent(skill.name)}`)) as { text?: string });
      const { versions } = skill.origin === "library" || skill.origin === "all-bots" ? { versions: [] }
        : ((await api(`/api/bots/${botId}/skills/${encodeURIComponent(skill.name)}/versions`).catch(() => ({ versions: [] }))) as { versions: SkillVersionRow[] });
      setViewing({ name: skill.name, text: result.text ?? "", versions });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("skills.error.load"));
    }
  };

  const restore = async () => {
    if (!viewing?.shown) return;
    setWorking(viewing.name);
    setError("");
    try {
      await api(`/api/bots/${botId}/skills/${encodeURIComponent(viewing.name)}/versions`, { method: "POST", body: JSON.stringify({ id: viewing.shown }) });
      setViewing(null);
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("skills.error.update"));
    } finally {
      setWorking("");
    }
  };
  const shownVersion = viewing?.versions.find((version) => version.id === viewing.shown);

  const viewer = viewing && (
      <div
        ref={skillDialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="skill-view-title"
        className="fixed inset-0 z-[90] flex items-center justify-center bg-black/45 p-6"
      >
        <div className="flex max-h-[min(760px,90vh)] w-full max-w-2xl flex-col rounded-2xl bg-card p-5 shadow-2xl">
          <div className="flex items-center justify-between gap-3">
            <div id="skill-view-title" className="text-[16px] font-semibold text-ink">{viewing.name}</div>
            <button
              type="button"
              onClick={() => setViewing(null)}
              className="rounded-md px-2 py-1 text-[13px] text-ink-secondary hover:bg-control hover:text-ink"
            >
              {t("common.close")}
            </button>
          </div>
          {viewing.versions.length > 0 && (
            <div className="mt-3 flex items-center gap-2">
              <Select
                size="sm"
                aria-label={t("skills.versions.label")}
                value={viewing.shown ?? ""}
                disabled={Boolean(working)}
                onChange={(e) => setViewing({ ...viewing, shown: e.target.value || undefined })}
              >
                <option value="">{t("skills.versions.current")}</option>
                {viewing.versions.map((version) => (
                  <option key={version.id} value={version.id}>
                    {t("skills.versions.until", { date: new Date(version.savedAt).toLocaleString(intlLocale(), { dateStyle: "medium", timeStyle: "short" }) })}
                  </option>
                ))}
              </Select>
              {shownVersion && (
                <button
                  type="button"
                  disabled={Boolean(working)}
                  onClick={() => void restore()}
                  className="rounded-lg bg-control px-2.5 py-1 text-[12px] text-ink hover:bg-raised-hover disabled:opacity-50"
                >
                  {t("skills.versions.restore")}
                </button>
              )}
            </div>
          )}
          {error && <div role="alert" className="mt-2 text-[12px] text-danger">{error}</div>}
          <pre
            tabIndex={0}
            aria-label={t("skills.fullSkill", { name: viewing.name })}
            className="mt-3 min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words rounded-xl bg-inset p-3 font-mono text-[12px] leading-relaxed text-ink"
          >
            {shownVersion?.text ?? viewing.text}
          </pre>
        </div>
      </div>
  );
  return { view, viewer };
}
