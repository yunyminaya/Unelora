// The person's own message in their one-to-one chat goes first. Sent while the bot works, it is steered into the running
// turn or waits in the queue, and the engine reads a steered message only once the tool call it is in returns: a command
// that polls CI can keep it unread for ten minutes. So once a tool call has run PERSON_FIRST_MS while the person's message
// waits unanswered, the turn is stopped and the message runs next, ahead of anything else queued in that chat.
// An engine that takes no message into a running turn leaves it in the queue. The turn is then paused at the first moment
// that loses nothing: while the model thinks, or once the step it is in ends or reaches QUEUED_STEP_MS. Only a
// person's own message does this: rooms, routines, teammates and apps wait their turn. Where several people write (a Team
// Cloud's shared chat), only the person whose request runs does it; anyone else's line waits in the queue
// and never reaches this. A turn waiting on the person (a question, a sign-in) or on a computer is
// never stopped this way.
import type { RuntimeEvent } from "../contracts.ts";
import { conversationLanguage, serverLine } from "../server-lines.ts";

export const PERSON_FIRST_MS = 60_000;
/** Quiet after the person's newest queued message before the turn is paused, so messages sent in a row are read together. */
export const QUEUED_QUIET_MS = 1_500;
/** How long one step may keep a message the engine cannot take. */
export const QUEUED_STEP_MS = 15_000;
/** How long a reply already being written may keep it. */
export const QUEUED_WRITING_MS = 30_000;
/** How soon a turn that was waiting on the person or a computer when its time came is looked at again. */
const RECHECK_MS = 10_000;

/** A message from the person that waits on the running turn. */
export interface PersonWait {
  /** Steered into the turn, so stopping the turn would drop it: this queues it again, ahead of the queue, with `note`
   * (what was stopped, for the model; on the newest one only) after the person's words. Absent when it already waits in
   * the queue. */
  requeue?(note?: string): void;
  /** Waiting in the queue because the engine takes no message into its turn: nothing the bot says or does answers it. */
  unread?: {
    /** False once the message ran or was removed. */
    queued(): boolean;
    /** Adds what the model is told after the person's words. */
    note(text: string): void;
  };
}

export interface PersonFirstDeps {
  waiting(threadId: string): boolean;
  /** Teammates work for this thread's turn, and stopping it would stop them. */
  delegating?(threadId: string): boolean;
  /** Stops the thread's running turn; `line` is the plain sentence the person sees for it. */
  stop(threadId: string, line: string): Promise<unknown>;
  firstMs?: number;
  now?(): number;
  /** Runs `run` after `ms`; the returned function cancels it. */
  schedule?(run: () => void, ms: number): () => void;
}

interface RunningTool {
  at: number;
  /** The tool and, for a shell call, its command, as the engine described it. */
  label: string;
}

interface Watch {
  tools: Map<string, RunningTool>;
  waits: PersonWait[];
  /** When the newest message came. */
  newestAt: number;
  /** The engine has shown work in this turn. Stopped before that, it may never have received the message the turn is for. */
  begun: boolean;
  /** The bot is writing words to the person now. */
  writing: boolean;
  /** A tool call returned since the newest waiting message, so the engine's next step has read it. */
  read: boolean;
  cancel: (() => void) | null;
  acted: boolean;
}

/** "45 s", "9 min". */
export function ranFor(ms: number): string {
  return ms < 90_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${Math.round(ms / 60_000)} min`;
}

export function stoppedLine(ms: number, language?: string): string {
  return ms < 90_000
    ? serverLine(language, "server.personFirst.stoppedSeconds", { seconds: Math.max(1, Math.round(ms / 1000)) })
    : serverLine(language, "server.personFirst.stoppedMinutes", { minutes: Math.round(ms / 60_000) });
}

/** What the model is told after the person's words, in the turn that answers them. */
export function stoppedNote(label: string, ms: number): string {
  return `[Unelora: your step ${JSON.stringify(label)} had run for ${ranFor(ms)} with this message unread, so it was stopped for you to answer first. Answer this now. If that step still matters, do not wait inside a command again: check it once, then use check_back or wait_until.]`;
}

export function pausedLine(language?: string): string {
  return serverLine(language, "server.personFirst.paused");
}

/** What the model is told after a message that paused its turn. `label` names a step that was cut short. */
export function pausedNote(label?: string): string {
  return `[Unelora: you were still working when this message arrived, so your turn was paused for you to read it now. Do what it says first. Then go on with the work you had not finished, unless this message changes or cancels it.${label ? ` Your step ${JSON.stringify(label)} was stopped partway: check what it did before you repeat it.` : ""}]`;
}

function toolLabel(event: Extract<RuntimeEvent, { type: "item.started" }>): string {
  const title = (event.title ?? "tool").trim() || "tool";
  const summary = event.summary?.replace(/\s+/g, " ").trim();
  return summary ? `${title}: ${summary}` : title;
}

export function createPersonFirst(deps: PersonFirstDeps) {
  const firstMs = Math.max(500, deps.firstMs ?? PERSON_FIRST_MS);
  const now = deps.now ?? Date.now;
  const schedule = deps.schedule ?? ((run: () => void, ms: number) => {
    const timer = setTimeout(run, ms);
    timer.unref?.();
    return () => clearTimeout(timer);
  });
  const watches = new Map<string, Watch>();

  const watchOf = (threadId: string): Watch => {
    let watch = watches.get(threadId);
    if (!watch) watches.set(threadId, (watch = { tools: new Map(), waits: [], newestAt: 0, begun: false, writing: false, read: false, cancel: null, acted: false }));
    return watch;
  };

  const disarm = (watch: Watch) => {
    watch.cancel?.();
    watch.cancel = null;
  };

  const forget = (threadId: string) => {
    const watch = watches.get(threadId);
    if (watch) disarm(watch);
    watches.delete(threadId);
  };

  const act = (threadId: string, watch: Watch, tool: RunningTool) => {
    watch.acted = true;
    const ran = now() - tool.at;
    const waits = watch.waits.splice(0);
    const noted = waits.findLast((wait) => wait.requeue);
    for (const wait of waits) wait.requeue?.(wait === noted ? stoppedNote(tool.label, ran) : undefined);
    void Promise.resolve().then(() => deps.stop(threadId, stoppedLine(ran, conversationLanguage(threadId)))).catch(() => {});
  };

  /** Pauses the turn for messages the engine could not take. A message steered into the same turn goes back to the queue first. */
  const pause = (threadId: string, watch: Watch, cut: RunningTool | null) => {
    watch.acted = true;
    const waits = watch.waits.splice(0);
    for (const wait of waits) wait.requeue?.();
    waits.findLast((wait) => wait.unread)?.unread?.note(pausedNote(cut?.label));
    void Promise.resolve().then(() => deps.stop(threadId, pausedLine(conversationLanguage(threadId)))).catch(() => {});
  };

  /** Acts once the oldest running tool call has held a waiting message for `firstMs`, or a message the engine could not
   * take can be read without losing work, else looks again then. */
  const check = (threadId: string) => {
    const watch = watches.get(threadId);
    if (!watch) return;
    disarm(watch);
    watch.waits = watch.waits.filter((wait) => wait.unread?.queued() !== false);
    if (watch.acted || watch.waits.length === 0) return;
    let oldest: RunningTool | null = null;
    for (const tool of watch.tools.values()) if (!oldest || tool.at < oldest.at) oldest = tool;
    const pauses = watch.begun && watch.waits.some((wait) => wait.unread) && !deps.delegating?.(threadId);
    if (!oldest && !pauses) return;
    const quietAt = watch.newestAt + (watch.writing && !oldest ? QUEUED_WRITING_MS : QUEUED_QUIET_MS);
    const dueAt = !pauses ? oldest!.at + firstMs
      : oldest ? Math.max(quietAt, oldest.at + Math.min(firstMs, QUEUED_STEP_MS)) : quietAt;
    const due = dueAt - now();
    if (due > 0) {
      watch.cancel = schedule(() => check(threadId), due);
      return;
    }
    if (deps.waiting(threadId)) {
      watch.cancel = schedule(() => check(threadId), RECHECK_MS);
      return;
    }
    if (pauses) pause(threadId, watch, oldest);
    else act(threadId, watch, oldest!);
  };

  const answered = (threadId: string) => {
    const watch = watches.get(threadId);
    if (!watch || !watch.read || watch.waits.length === 0) return;
    watch.waits = watch.waits.filter((wait) => wait.unread);
    if (watch.waits.length === 0) disarm(watch);
  };

  const begin = (threadId: string): Watch => {
    const watch = watchOf(threadId);
    const first = !watch.begun;
    watch.begun = true;
    if (first && watch.waits.length > 0) check(threadId);
    return watch;
  };

  return {
    /** The person's own message is waiting on this thread's running turn. */
    wait(threadId: string, wait: PersonWait): void {
      const watch = watchOf(threadId);
      watch.waits.push(wait);
      watch.newestAt = now();
      watch.read = false;
      check(threadId);
    },

    onEvent(event: RuntimeEvent): void {
      const { threadId } = event;
      switch (event.type) {
        case "turn.started": {
          const sentWhileStarting = watches.get(threadId)?.waits.filter((wait) => wait.unread?.queued()) ?? [];
          const newestAt = watches.get(threadId)?.newestAt ?? 0;
          forget(threadId);
          if (sentWhileStarting.length) Object.assign(watchOf(threadId), { waits: sentWhileStarting, newestAt });
          return;
        }
        case "turn.completed":
          forget(threadId);
          return;
        case "item.started": {
          if (event.itemType !== "tool" || !event.itemId) return;
          const watch = watchOf(threadId);
          watch.begun = true;
          watch.writing = false;
          watch.tools.set(event.itemId, { at: now(), label: toolLabel(event) });
          check(threadId);
          return;
        }
        case "item.completed": {
          if (event.itemType === "assistant_text") {
            const watch = watches.get(threadId);
            if (watch) watch.writing = false;
            if (!event.synthetic) answered(threadId);
            check(threadId);
            return;
          }
          const watch = watches.get(threadId);
          if (event.itemType !== "tool" || !watch) return;
          if (event.itemId) watch.tools.delete(event.itemId);
          watch.read = true;
          // The engine's next step reads a steered message with this result, so queueing it again would run it twice:
          // a long call after this one may still be stopped for the person, but nothing is put back in the queue.
          watch.waits = watch.waits.map((wait): PersonWait => (wait.requeue ? {} : wait));
          check(threadId);
          return;
        }
        case "content.delta":
          if (event.streamKind !== "assistant_text") begin(threadId).writing = false;
          else if (!event.synthetic && event.delta.trim()) {
            watchOf(threadId).writing = true;
            begin(threadId);
            answered(threadId);
          }
          return;
      }
    },

    forget,
  };
}

export type PersonFirst = ReturnType<typeof createPersonFirst>;
