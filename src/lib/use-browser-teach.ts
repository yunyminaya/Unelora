import { useState } from "react";

import { prependComposerDraft } from "@/lib/drafts";
import { withBrowserScope } from "@/lib/team-browser";
import { api } from "@/state/store";

/** The demonstration under way in a bot's browser; finishing puts its steps in that conversation's composer, unsent. */
export function useBrowserTeach({ botId, threadId, scope, onError }: { botId: string; threadId: string | undefined; scope: Record<string, string>; onError: (message: string) => void }) {
  const [recording, setRecording] = useState(false);
  const [busy, setBusy] = useState(false);
  const ask = async (action: "start" | "finish" | "cancel") => {
    setBusy(true);
    try {
      const answer = await api<{ recording: boolean; request?: string }>(withBrowserScope(`/api/bots/${botId}/browser/teach`, scope), { method: "POST", body: JSON.stringify({ action }) });
      setRecording(answer.recording);
      if (answer.request) prependComposerDraft(`bot:${botId}:${threadId ?? ""}`, answer.request);
    } catch (error) {
      if (action !== "start") setRecording(false);
      onError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };
  return { recording, busy, start: () => void ask("start"), finish: () => void ask("finish"), cancel: () => void ask("cancel") };
}
