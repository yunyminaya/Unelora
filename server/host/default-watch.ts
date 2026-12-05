import type { Routine } from "../routines.ts";

export const WATCH_NAME = "Keep an eye on my day";
export const WATCH_INSTRUCTIONS = [
  "Keep an eye on my day for me.",
  "- Email: pick what I must not miss: mail that needs my reply, mail from someone I meet today, and anything with a deadline. Leave out newsletters, receipts and notifications.",
  "- Meetings: before a meeting with other people, prepare me in a few lines: who they are, why we are meeting, what is still open, and one next step.",
].join("\n");
/** Without connected apps the watch reads only what the person's routines finished: no AI turn, rows straight into the brief. */
export const RUNS_WATCH_INSTRUCTIONS = "Keep an eye on my day for me: tell me what my routines finished, and what still needs me.";
export const WATCH_CHECKS = ["calendar", "mail", "runs"] as const;
export const RUNS_WATCH_CHECKS = ["runs"] as const;
export const WATCH_EVERY_MINUTES = 15;

/** The default watch as the server made it: on, and named, worded and timed as made. One the person paused or changed
 * is theirs. */
export function watchAsMade(routine: Pick<Routine, "name" | "prompt" | "enabled" | "deliver" | "schedule">): boolean {
  return routine.deliver === "brief" && routine.enabled && routine.name === WATCH_NAME && (routine.prompt === WATCH_INSTRUCTIONS || routine.prompt === RUNS_WATCH_INSTRUCTIONS)
    && routine.schedule.type === "interval" && routine.schedule.everyMinutes === WATCH_EVERY_MINUTES;
}
