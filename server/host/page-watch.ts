// What a routine that watches web pages compares: a page's words between two reads, and the part that changed.
import { fetchPageText, type PageResult } from "../wait-probes.ts";
import { clip } from "./text-clip.ts";

export const PAGE_TEXT_MAX = 60_000;
const CHANGE_MAX = 3_000;
const CONTEXT_WORDS = 12;

export interface PageChange { url: string; before: string; after: string }
export type PageReader = (url: string) => Promise<PageResult>;

const CLOCK = /\b\d{1,2}:\d{2}(?::\d{2})?(?:\s?[ap]\.?m\b\.?)?/gi;
const AGE = /\b(?:\d+|an?)\s+(?:second|sec|minute|min|hour|hr)s?\s+ago\b|\bhace\s+(?:\d+|una?)\s+(?:segundo|minuto|hora)s?\b/gi;

/** Clock times and "5 minutes ago" move on every load, so they are never a change. */
const steady = (text: string): string => text.replace(AGE, " ").replace(CLOCK, " ").replace(/\s+/g, " ").trim();

export const samePage = (before: string, after: string): boolean => steady(before) === steady(after);

const RUN = 4;
const runsOf = (words: readonly string[]): string[] => words.slice(0, Math.max(0, words.length - RUN + 1)).map((_, at) => words.slice(at, at + RUN).join(" "));

/** The stretches of `words` that `other` does not have, each with a little of the page around it. */
function onlyIn(words: readonly string[], other: readonly string[]): string {
  const known = new Set(runsOf(other));
  const shown = new Uint8Array(words.length);
  const shared = new Uint8Array(words.length);
  runsOf(words).forEach((run, at) => { if (known.has(run)) shared.fill(1, at, at + RUN); });
  shared.forEach((is, at) => { if (!is) shown.fill(1, Math.max(0, at - CONTEXT_WORDS), at + CONTEXT_WORDS + 1); });
  const parts: string[] = [];
  words.forEach((word, at) => {
    if (!shown[at]) return;
    if (at === 0 || !shown[at - 1]) parts.push(word);
    else parts[parts.length - 1] += ` ${word}`;
  });
  return clip(parts.join(" … "), CHANGE_MAX);
}

/** Every part of the page that changed, as it was and as it is now. */
export function pageChange(url: string, before: string, after: string): PageChange {
  const old = steady(before).split(" "), fresh = steady(after).split(" ");
  return { url, before: onlyIn(old, fresh), after: onlyIn(fresh, old) };
}

export const readWatchedPage: PageReader = async (url) => {
  const page = await fetchPageText(url);
  return page.ok ? { ok: true, text: page.text.slice(0, PAGE_TEXT_MAX) } : page;
};
