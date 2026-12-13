// Who a WhatsApp-linked bot answers (server/whatsapp-audience.ts keeps it): only the owner's customers, or everyone who
// writes, and never the numbers on the "never answer" list. Shared so the card parses an import the way the server checks it.

export type WhatsAppAudienceMode = "list" | "everyone";

export const AUDIENCE_LIST_MAX = 5_000;
export const AUDIENCE_NOTE_MAX = 500;
export const AUDIENCE_PENDING_MAX = 100;
export const AUDIENCE_PREVIEW_MAX = 120;

/** A number someone wrote from who isn't on either list yet, waiting for the owner to sort it. */
export interface WhatsAppPending {
  chat: string;
  number: string | null;
  at: number;
  count: number;
  preview: string;
}

export interface WhatsAppAudienceView {
  mode: WhatsAppAudienceMode;
  customers: string[];
  never: string[];
  note: string;
  pending: WhatsAppPending[];
}

/** A chat WhatsApp gave no number for: listed by its LID address instead. */
const LID = /^\d{1,20}@lid$/;

/** One entry as stored: the international number's digits (6 to 15), or a LID chat address. Null when it is neither. */
export function audienceEntry(raw: string): string | null {
  const text = raw.trim();
  if (LID.test(text)) return text;
  if (!/^[+\d\s().\-/]+$/.test(text)) return null;
  let digits = text.replace(/\D/g, "");
  if (!text.startsWith("+") && digits.startsWith("00")) digits = digits.slice(2);
  return digits.length >= 6 && digits.length <= 15 ? digits : null;
}

/** Every number in pasted text, a CSV export or a contacts file (vCard): one per line, or separated by commas or semicolons. */
export function parseAudienceNumbers(text: string): { numbers: string[]; skipped: number } {
  const vcard = /BEGIN:VCARD/i.test(text);
  const cells = vcard
    ? [...text.matchAll(/^(?:item\d+\.)?TEL[^:\n]*:(.+)$/gim)].map((match) => match[1]!)
    : text.split(/[\n\r,;\t]|:::/);
  const numbers: string[] = [];
  let skipped = 0;
  for (const cell of cells) {
    const value = cell.replace(/^"|"$/g, "").trim().replace(/^tel:/i, "");
    if (!value) continue;
    const entry = audienceEntry(value);
    if (entry) { if (!numbers.includes(entry)) numbers.push(entry); }
    else if (/\d{6,}/.test(value.replace(/\D/g, ""))) skipped++;
  }
  return { numbers, skipped };
}

/** How the card shows an entry: a number with its plus sign, or a chat without a number by its last digits. */
export const audienceLabel = (entry: string): string => (LID.test(entry) ? `WhatsApp …${entry.replace(/@lid$/, "").slice(-4)}` : `+${entry}`);
