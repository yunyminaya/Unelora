// The WhatsApp Web connection behind server/whatsapp-links.ts, through Baileys (@whiskeysockets/baileys 7.1.1). Loaded
// only when a bot is linked, so a server with no WhatsApp never loads it.
// Baileys 7.1.1 facts: right after a QR is scanned WhatsApp closes with 515 and expects a new connection; 401 means the
// phone removed the device; 405 refuses the client build and is not a logout; the account's own chat may arrive as
// either `notify` or `append`, under its phone-number form or its LID form.
import type { ConnectWhatsApp, WhatsAppConnection, WhatsAppEvents } from "./whatsapp-links.ts";

const RETRY_MS = [2_000, 5_000, 15_000, 60_000, 5 * 60_000];

interface SilentLogger {
  level: string;
  child(): SilentLogger;
  trace(): void; debug(): void; info(): void; warn(): void; error(): void;
}
const silent: SilentLogger = { level: "silent", child: () => silent, trace() {}, debug() {}, info() {}, warn() {}, error() {} };

type Message = { key?: { id?: string | null; remoteJid?: string | null; remoteJidAlt?: string | null; fromMe?: boolean | null }; messageTimestamp?: number | { toNumber(): number } | null; message?: Record<string, unknown> | null };

/** The words of a text message, or "" for anything else (media, reactions, calls). */
export function messageText(message: Message["message"]): string {
  if (!message) return "";
  const inner = (message.ephemeralMessage as { message?: Message["message"] } | undefined)?.message;
  if (inner) return messageText(inner);
  if (typeof message.conversation === "string") return message.conversation;
  const extended = message.extendedTextMessage as { text?: unknown } | undefined;
  return typeof extended?.text === "string" ? extended.text : "";
}

const seconds = (stamp: Message["messageTimestamp"]): number => (typeof stamp === "number" ? stamp : stamp && typeof stamp.toNumber === "function" ? stamp.toNumber() : 0);
/** "15551234567:12@s.whatsapp.net" → "15551234567@s.whatsapp.net". */
export const withoutDevice = (jid: string): string => jid.replace(/:\d+@/, "@");

/** The phone number behind a private chat: its own address when it is a number, else the number form WhatsApp sends beside a
 * LID chat (`remoteJidAlt`). Null when WhatsApp gave none. */
export function chatNumber(chat: string, alt?: string | null): string | null {
  for (const jid of [chat, alt]) {
    const found = jid ? /^(\d{6,15})(?::\d+)?@s\.whatsapp\.net$/.exec(jid) : null;
    if (found) return found[1]!;
  }
  return null;
}

export const connectBaileys: ConnectWhatsApp = async (folder: string, events: WhatsAppEvents): Promise<WhatsAppConnection> => {
  const baileys = await import("@whiskeysockets/baileys");
  const { makeWASocket, useMultiFileAuthState, DisconnectReason, Browsers } = baileys;
  let stopped = false;
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let socket: ReturnType<typeof makeWASocket> | undefined;

  const later = (wait: number) => {
    timer = setTimeout(() => { void open().catch(() => { if (!stopped) later(RETRY_MS[Math.min(failures++, RETRY_MS.length - 1)]!); }); }, wait);
  };
  const open = async (): Promise<void> => {
    if (stopped) return;
    const { state, saveCreds } = await useMultiFileAuthState(folder);
    const current = makeWASocket({ auth: state, logger: silent, browser: Browsers.macOS("Unelora"), markOnlineOnConnect: false, syncFullHistory: false });
    socket = current;
    current.ev.on("creds.update", () => { void saveCreds(); });
    current.ev.on("connection.update", (update) => {
      if (socket !== current) return;
      if (update.qr) events.qr(update.qr);
      if (update.connection === "open") {
        failures = 0;
        const user = current.user;
        const chats = [user?.id, user?.lid].filter((jid): jid is string => typeof jid === "string" && jid.length > 0).map(withoutDevice);
        const number = user?.id ? withoutDevice(user.id).replace(/@.*/, "") : null;
        events.open({ chats, number });
      }
      if (update.connection === "close") {
        const code = (update.lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode;
        const loggedOut = code === DisconnectReason.loggedOut;
        events.closed(loggedOut);
        if (loggedOut || stopped) return;
        const wait = code === DisconnectReason.restartRequired ? 0 : RETRY_MS[Math.min(failures, RETRY_MS.length - 1)]!;
        failures++;
        later(wait);
      }
    });
    current.ev.on("messages.upsert", ({ messages, type }) => {
      if (socket !== current || (type !== "notify" && type !== "append")) return;
      for (const message of messages as Message[]) {
        const id = message.key?.id, chat = message.key?.remoteJid;
        if (!id || !chat) continue;
        const text = messageText(message.message);
        if (!text) continue;
        const number = chatNumber(chat, message.key?.remoteJidAlt);
        events.line({ id, chat: withoutDevice(chat), ...(number ? { number } : {}), fromMe: message.key?.fromMe === true, text, at: seconds(message.messageTimestamp) * 1000 });
      }
    });
  };

  await open();

  return {
    async send(chat, text) {
      const sent = await socket?.sendMessage(chat, { text });
      return sent?.key?.id ?? undefined;
    },
    async typing(chat) {
      await socket?.sendPresenceUpdate("composing", chat);
    },
    async logout() {
      stopped = true;
      if (timer) clearTimeout(timer);
      await socket?.logout();
    },
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      void socket?.end(undefined).catch(() => {});
      socket = undefined;
    },
  };
};
