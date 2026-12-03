import type { ConnectorCall } from "../shared/outbound.ts";

interface SendShape { to: readonly string[]; rest: readonly string[] }

const MAIL_REST = ["subject", "body", "message_body", "is_html", "user_id", "thread_id", "from_email", "save_to_sent_items", "in_reply_to", "references"];
const MAIL_TO = ["recipient_email", "to", "to_email", "extra_recipients", "cc", "bcc", "cc_emails", "bcc_emails"];
const CHAT_REST = ["text", "markdown_text", "content", "message", "body", "parse_mode", "thread_ts", "reply_to_message_id", "preview_url"];

/** Every place an argument can name a receiver, per tool. Security: an argument not listed here may name one more, so a
 * call carrying it gets no standing permission; so do attachments and every tool not listed. */
const SHAPES: Readonly<Record<string, SendShape>> = {
  GMAIL_SEND_EMAIL: { to: MAIL_TO, rest: MAIL_REST },
  OUTLOOK_SEND_EMAIL: { to: MAIL_TO, rest: MAIL_REST },
  OUTLOOK_OUTLOOK_SEND_EMAIL: { to: MAIL_TO, rest: MAIL_REST },
  EMAIL_SEND_MESSAGE: { to: ["to", "cc", "bcc"], rest: ["subject", "text", "body", "html", "account"] },
  SLACK_SEND_MESSAGE: { to: ["channel", "channel_id"], rest: CHAT_REST },
  SLACK_CHAT_POST_MESSAGE: { to: ["channel", "channel_id"], rest: CHAT_REST },
  TELEGRAM_SEND_MESSAGE: { to: ["chat_id"], rest: CHAT_REST },
  WHATSAPP_SEND_MESSAGE: { to: ["to_number", "to"], rest: [...CHAT_REST, "phone_number_id"] },
  DISCORDBOT_CREATE_MESSAGE: { to: ["channel_id"], rest: CHAT_REST },
};

/** What "Always allow" on a send covers: this tool, this account, exactly these receivers. Null when they cannot all be read. */
export function trustedSendKey(calls: readonly ConnectorCall[]): string | null {
  const call = calls.length === 1 ? calls[0]! : null;
  const shape = call && Object.hasOwn(SHAPES, call.slug) ? SHAPES[call.slug]! : null;
  const args = call?.arguments;
  if (!call || !shape || !args || typeof args !== "object" || Array.isArray(args)) return null;
  const receivers = new Set<string>();
  for (const [name, value] of Object.entries(args)) {
    if (value === undefined || value === null || value === "" || (Array.isArray(value) && !value.length)) continue;
    if (!shape.to.includes(name)) {
      if (!shape.rest.includes(name)) return null;
      continue;
    }
    for (const one of Array.isArray(value) ? value : [value]) {
      if (typeof one !== "string" && typeof one !== "number") return null;
      const receiver = String(one).trim().toLowerCase();
      if (!/^[^\s,;<>"]{1,200}$/u.test(receiver)) return null;
      receivers.add(receiver);
    }
  }
  if (!receivers.size || receivers.size > 10) return null;
  // The sending number and account are part of what was agreed, so another one asks again.
  const from = ["account", "from_email", "phone_number_id"].flatMap((name) => { const value = (args as Record<string, unknown>)[name]; return typeof value === "string" && value ? [value] : []; });
  return `send:${[call.slug, ...(call.account ? [call.account] : []), ...from].join(" ")} → ${[...receivers].sort().join(", ")}`;
}
