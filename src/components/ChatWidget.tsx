import { useEffect, useRef, useState } from "react";
import { MousePointerClick } from "lucide-react";
import { appendComposerDraft } from "@/lib/drafts";
import { t } from "@/lib/i18n";

export const WIDGET_LANG = "unelora-ui";
export const WIDGET_MAX_SOURCE = 200_000;
export const WIDGET_REPLY_MAX = 2_000;
const MIN_HEIGHT = 48;
const MAX_HEIGHT = 720;

/** Security: the frame runs the bot's scripts in an opaque origin (no allow-same-origin), so it reads nothing of the
 * app, its storage or cookies; the policy lets it fetch, connect to or submit nothing, and the sandbox blocks popups,
 * downloads and navigating the app. Known open risk: Chromium's CSP does not cover WebRTC, so a component could still
 * send what the person types into it through a STUN request. */
export const WIDGET_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; form-action 'none'; base-uri 'none'";

const PRELUDE = `<script>(()=>{const post=(m)=>parent.postMessage(Object.assign({unelora:1},m),"*");
window.unelora={reply:(text)=>post({kind:"reply",text:String(text)})};
const size=()=>post({kind:"height",value:Math.ceil(document.documentElement.scrollHeight)});
addEventListener("load",size);new ResizeObserver(size).observe(document.documentElement);})();</script>`;

export function widgetDocument(source: string, dark: boolean): string {
  const scheme = dark ? "color-scheme:dark;color:#e8e8e8" : "color-scheme:light;color:#1a1a1a";
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${WIDGET_CSP}">`
    + `<style>html,body{margin:0;padding:8px;font:14px system-ui,sans-serif;background:transparent;${scheme}}</style>${PRELUDE}${source}`;
}

export type WidgetMessage = { kind: "height"; value: number } | { kind: "reply"; text: string };

export function readWidgetMessage(data: unknown): WidgetMessage | null {
  if (!data || typeof data !== "object" || (data as { unelora?: unknown }).unelora !== 1) return null;
  const { kind, value, text } = data as { kind?: unknown; value?: unknown; text?: unknown };
  if (kind === "height" && typeof value === "number" && Number.isFinite(value)) {
    return { kind, value: Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, value)) };
  }
  if (kind === "reply" && typeof text === "string" && text.trim()) return { kind, text: text.slice(0, WIDGET_REPLY_MAX) };
  return null;
}

/** A component's answer goes into the composer, never sent: the person reads it and presses Send. */
export function ChatWidget({ source, draftId }: { source: string; draftId?: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(160);
  const [noted, setNoted] = useState(false);
  const dark = typeof document !== "undefined" && document.documentElement.classList.contains("dark");
  useEffect(() => {
    const listen = (event: MessageEvent) => {
      if (!frame.current || event.source !== frame.current.contentWindow) return;
      const message = readWidgetMessage(event.data);
      if (message?.kind === "height") setHeight(message.value);
      if (message?.kind === "reply" && draftId) { appendComposerDraft(draftId, message.text); setNoted(true); }
    };
    window.addEventListener("message", listen);
    return () => window.removeEventListener("message", listen);
  }, [draftId]);
  if (source.length > WIDGET_MAX_SOURCE) return <p role="alert" className="text-[12px] text-danger">{t("chat.widget.tooBig")}</p>;
  return <div data-chat-widget className="my-2 overflow-hidden rounded-lg border border-hairline/40">
    <iframe ref={frame} sandbox="allow-scripts" referrerPolicy="no-referrer" srcDoc={widgetDocument(source, dark)} title={t("chat.widget.title")}
      style={{ height }} className="block w-full border-0 bg-transparent" />
    <div className="flex items-center gap-1.5 border-t border-hairline/40 px-2 py-1 text-[11px] text-ink-tertiary">
      <MousePointerClick className="size-3" aria-hidden />
      <span>{noted ? t("chat.widget.inComposer") : t("chat.widget.note")}</span>
    </div>
  </div>;
}
