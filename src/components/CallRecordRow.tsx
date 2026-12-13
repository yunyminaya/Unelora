import { useMemo, useState } from "react";
import { AudioLines, ChevronRight } from "lucide-react";

import { formatCallDuration } from "../../shared/live-call";
import { callRecordIsPartial, callRecordLines } from "@/lib/call-record";
import { intlLocale, t } from "@/lib/i18n";
import type { Message } from "@/state/store";
import { CallLineItem, CallSheet } from "./CallSheet";
import type { LiveSpokenLine } from "../../shared/wire";

export function CallRecordRow({ message, transcript, botName, threadId, busy, hasMore }: {
  message: Message;
  transcript: readonly Message[];
  botName: string;
  threadId?: string;
  busy: boolean;
  hasMore: boolean;
}) {
  const [open, setOpen] = useState(false);
  const call = message.call;
  const callId = call?.callId;
  const lines = useMemo(() => (callId === undefined ? [] : callRecordLines(transcript, callId)), [transcript, callId]);
  if (!call) return null;
  const title = call.title?.trim() || t("chat.callRecord.title", { name: botName });
  const duration = formatCallDuration(call.seconds);
  const partial = callRecordIsPartial(transcript, call, hasMore);
  // A labelled group, not a <section>: a named section is a landmark, and every call would add one.
  // The title line is the button a keyboard reaches, since a list cannot sit inside a button.
  return (
    <>
      <div
        role="group"
        data-testid="call-record"
        aria-label={t("chat.callRecord.label", { title, duration })}
        title={new Date(call.endedAt).toLocaleString(intlLocale())}
        onClick={() => setOpen(true)}
        className="mx-auto flex w-fit max-w-[min(32rem,90%)] cursor-pointer flex-col items-center gap-1 rounded-2xl border border-hairline/40 bg-panel px-4 py-2 text-[13px] text-ink-secondary transition-colors hover:border-hairline hover:bg-raised"
      >
        <button
          type="button"
          aria-haspopup="dialog"
          aria-label={t("chat.callRecord.open", { title })}
          className="flex max-w-full items-center gap-2 rounded-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
        >
          <AudioLines size={14} aria-hidden="true" className="shrink-0 text-accent" />
          <span className="min-w-0 truncate font-medium text-ink">{title}</span>
          <span className="shrink-0 tabular-nums">{`· ${duration}`}</span>
          <ChevronRight size={13} aria-hidden="true" className="-mr-1 shrink-0 text-ink-tertiary" />
        </button>
        {lines.length > 0 && (
          <ul className="flex max-w-full min-w-0 flex-col gap-0.5 text-[13px]">
            {lines.map((line) => <CallLineItem key={line.id} line={line} busy={busy} />)}
          </ul>
        )}
        {call.spoken?.length ? <SpokenLines spoken={call.spoken} /> : null}
        {partial && <p className="max-w-full text-center text-[12px] text-ink-tertiary">{t("chat.callRecord.partial")}</p>}
      </div>
      {open && (
        <CallSheet
          message={message}
          transcript={transcript}
          botName={botName}
          threadId={threadId}
          busy={busy}
          partial={partial}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

/** The voice's own words on a call, as said, in the chat: a person reads what they heard. */
function SpokenLines({ spoken }: { spoken: readonly LiveSpokenLine[] }) {
  return (
    <div data-testid="call-spoken" className="flex max-w-full min-w-0 flex-col gap-1 text-left text-[14px] text-ink">
      {spoken.map((line, index) => <p key={`${line.at}-${index}`} className="whitespace-pre-wrap break-words">{line.text.trim()}</p>)}
    </div>
  );
}

/** A call that is still on: the voice's words written into the chat as it speaks. The call's record takes this row's
 * place when it ends. */
export function LiveCallSpokenRow({ message, botName }: { message: Message; botName: string }) {
  const live = message.callLive;
  if (!live?.spoken.length) return null;
  return (
    <div
      role="group"
      data-testid="call-live"
      aria-label={t("chat.callRecord.title", { name: botName })}
      className="mx-auto flex w-fit max-w-[min(32rem,90%)] flex-col items-start gap-1 rounded-2xl border border-hairline/40 bg-panel px-4 py-2 text-[13px] text-ink-secondary"
    >
      <span className="flex items-center gap-2"><AudioLines size={14} aria-hidden="true" className="shrink-0 text-accent" /><span className="font-medium text-ink">{t("chat.callRecord.title", { name: botName })}</span></span>
      <SpokenLines spoken={live.spoken} />
    </div>
  );
}
