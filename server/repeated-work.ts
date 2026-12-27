import { textConcepts } from "../shared/concepts.ts";
import { redactSecretsInText } from "../shared/redact.ts";
import { fitWords } from "../shared/skill-fit.ts";
import { isOrderWord } from "./turn-route.ts";

export const REPEATS = 3;
/** Fewer tool steps than this is an answer, not a job worth a procedure. */
export const JOB_MIN_STEPS = 2;
const ALIKE = 0.6;
const KEPT_PER_BOT = 60;
const OFFERED_PER_BOT = 60;
const FORGET_MS = 60 * 24 * 60 * 60_000;
const ASK_CHARS = 200;

export interface DoneJob { botId: string; threadId: string; at: number; marks: string[]; ask: string }
export interface RepeatedWorkState { jobs: DoneJob[]; offered: { botId: string; at: number; marks: string[] }[] }

const SMALL_WORDS = new Set((
  "los las del una uno unos unas por para con sin que como mas muy este esta estos estas ese esa mis tus sus nos les favor " +
  "enero febrero marzo abril mayo junio julio agosto septiembre setiembre octubre noviembre diciembre " +
  "january february march april may june july august september october november december " +
  "lunes martes miercoles jueves viernes sabado domingo monday tuesday wednesday thursday friday saturday sunday " +
  "hoy ayer manana dia semana mes ano today yesterday tomorrow day week month year please make prepare give get"
).split(" "));

/** A word that changes from one time to the next while the job stays the same: a verb, a date, a joining word. */
function isPassing(word: string): boolean {
  const plain = word.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
  return /^\d+$/.test(plain) || SMALL_WORDS.has(plain) || isOrderWord(word);
}

/** What an ask is about: its subjects, and its words that name none. */
function marksOf(ask: string): string[] {
  const words = (ask.match(/[\p{L}\p{N}]+/gu) ?? []);
  return [...new Set(words.flatMap((word) => {
    const concepts = [...textConcepts(word)];
    return concepts.length ? concepts.map((concept) => `#${concept}`) : isPassing(word) ? [] : fitWords(word);
  }))];
}

/** Two or more shared marks, and most of the shorter ask. */
function alike(a: readonly string[], b: readonly string[]): boolean {
  const shared = a.filter((mark) => b.includes(mark)).length;
  return shared >= 2 && shared / Math.min(a.length, b.length) >= ALIKE;
}

const isJob = (value: unknown): value is DoneJob => {
  const job = value as Partial<DoneJob> | null;
  return typeof job?.botId === "string" && typeof job.threadId === "string" && typeof job.at === "number"
    && typeof job.ask === "string" && Array.isArray(job.marks) && job.marks.every((mark) => typeof mark === "string");
};

/** Notices a kind of work a person asks one bot for again and again, across conversations. */
export class RepeatedWork {
  #state: RepeatedWorkState;

  constructor(saved?: unknown) {
    const raw = saved as Partial<RepeatedWorkState> | undefined;
    this.#state = {
      jobs: Array.isArray(raw?.jobs) ? raw.jobs.filter(isJob) : [],
      offered: Array.isArray(raw?.offered) ? raw.offered.filter((item) => isJob({ ...item, threadId: "", ask: "" })) : [],
    };
  }

  get state(): RepeatedWorkState {
    return this.#state;
  }

  /** The asks alike, oldest first, when this finished job is the third of its kind; each kind is returned once. */
  note(job: { botId: string; threadId: string; ask: string; steps: number; at: number }): string[] | null {
    const marks = marksOf(job.ask);
    if (job.steps < JOB_MIN_STEPS || marks.length < 2) return null;
    const mine = <T extends { botId: string }>(items: readonly T[]) => items.filter((item) => item.botId === job.botId);
    if (mine(this.#state.offered).some((item) => alike(item.marks, marks))) return null;
    const others = this.#state.jobs.filter((item) => item.botId !== job.botId);
    const kept = mine(this.#state.jobs).filter((item) => job.at - item.at < FORGET_MS);
    const done: DoneJob = { botId: job.botId, threadId: job.threadId, at: job.at, marks, ask: redactSecretsInText(job.ask).replace(/\s+/g, " ").trim().slice(0, ASK_CHARS) };
    const same = [...kept.filter((item) => alike(item.marks, marks)), done];
    if (same.length < REPEATS) {
      this.#state.jobs = [...others, ...[...kept, done].slice(-KEPT_PER_BOT)];
      return null;
    }
    this.#state.jobs = [...others, ...kept.filter((item) => !same.includes(item))];
    this.#state.offered = [
      ...this.#state.offered.filter((item) => item.botId !== job.botId),
      ...[...mine(this.#state.offered), { botId: job.botId, at: job.at, marks }].slice(-OFFERED_PER_BOT),
    ];
    return same.map((item) => item.ask);
  }

  /** True when something was forgotten. */
  drop(gone: { botId?: string; threadId?: string }): boolean {
    const before = this.#state.jobs.length + this.#state.offered.length;
    this.#state.jobs = this.#state.jobs.filter((job) => job.botId !== gone.botId && job.threadId !== gone.threadId);
    this.#state.offered = this.#state.offered.filter((item) => item.botId !== gone.botId);
    return this.#state.jobs.length + this.#state.offered.length < before;
  }
}
