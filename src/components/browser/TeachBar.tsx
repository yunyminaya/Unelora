import { GraduationCap } from "lucide-react";

import { t } from "@/lib/i18n";

/** Shown while a person demonstrates a task in a bot's browser. */
export function TeachBar({ busy, onFinish, onCancel }: { busy: boolean; onFinish: () => void; onCancel: () => void }) {
  return <div role="status" className="flex shrink-0 items-center gap-2 border-b border-hairline/30 px-3 py-2 text-[12px] text-ink">
    <GraduationCap size={14} aria-hidden="true" className="shrink-0" />
    <span className="min-w-0 flex-1">{t("browser.teach.recording")}</span>
    <button type="button" disabled={busy} className="shrink-0 rounded-md border border-hairline px-2 py-1 hover:bg-inset disabled:opacity-40" onClick={onCancel}>{t("common.cancel")}</button>
    <button type="button" disabled={busy} className="shrink-0 rounded-md border border-hairline px-2 py-1 hover:bg-inset disabled:opacity-40" onClick={onFinish}>{t("browser.teach.finish")}</button>
  </div>;
}
