// Follow-ups (check_back, wait_until) that a routine run or work handed on for the person sets for itself. Nobody is
// there to stop them, so each run's are capped: how many, how far ahead, and how deep a follow-up's own follow-up goes.
// The count is kept on disk, so neither a follow-up that already ran nor a restart gives a run more.
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";

import { writeFileAtomic } from "../atomic.ts";

export const FOLLOW_UP_FILE = "follow-ups.json";
/** Per run (a routine run, or the root of work handed on): follow-ups it may set, how far ahead, and how many levels deep. */
export const FOLLOW_UP_LIMITS = {
  perRun: 3,
  aheadMs: 24 * 60 * 60_000,
  levels: 2,
} as const;
/** A run's count is forgotten this long after its last follow-up: well past the deepest chain the limits allow. */
const KEEP_MS = 7 * 24 * 60 * 60_000;

/** Security invariant: harness-set only. The run a turn counts against and its depth: 0 for the run itself, then one more
 * for each follow-up, which keeps the run's origin and so never gains authority over it. */
export const followUpLineageSchema = z.object({
  run: z.string().min(1).max(200),
  level: z.number().int().min(0).max(FOLLOW_UP_LIMITS.levels),
});
export type FollowUpLineage = z.infer<typeof followUpLineageSchema>;

export const FOLLOW_UP_MESSAGES = {
  deep: "This turn is already a follow-up of a follow-up, so it cannot set another. Finish in this turn and tell the person what is left.",
  spent: `This run already set ${FOLLOW_UP_LIMITS.perRun} follow-ups, the most it may. Finish in this turn.`,
  far: `A routine run or work handed on may look again at most ${FOLLOW_UP_LIMITS.aheadMs / 3_600_000} hours ahead. Pick a sooner time, or finish in this turn.`,
} as const;

const fileSchema = z.object({ version: z.literal(1), runs: z.record(z.string(), z.object({ count: z.number().int().min(0), at: z.number() })) });

/** The follow-up's own lineage: one level deeper in the same run. */
export const nextLevel = (lineage: FollowUpLineage): FollowUpLineage => ({ run: lineage.run, level: lineage.level + 1 });

export function createFollowUpBudget(deps: { dataDir: string; file?: string; now?: () => number; log?: (text: string) => void }) {
  const file = deps.file ?? join(deps.dataDir, FOLLOW_UP_FILE);
  const now = deps.now ?? Date.now;
  const log = deps.log ?? ((text: string) => console.error(text));
  const runs = load();

  function load(): Map<string, { count: number; at: number }> {
    try {
      const parsed = fileSchema.safeParse(JSON.parse(readFileSync(file, "utf8")));
      return new Map(parsed.success ? Object.entries(parsed.data.runs) : []);
    } catch {
      return new Map();
    }
  }

  function drop(at: number): void {
    for (const [run, entry] of runs) if (at - entry.at > KEEP_MS) runs.delete(run);
  }

  return {
    /** Why this turn may not set a follow-up `aheadMs` from now, or null. Unparsed: the wait's hours, the check-back's time. */
    refusal(lineage: FollowUpLineage, aheadMs: number): string | null {
      if (lineage.level >= FOLLOW_UP_LIMITS.levels) return FOLLOW_UP_MESSAGES.deep;
      if (aheadMs > FOLLOW_UP_LIMITS.aheadMs) return FOLLOW_UP_MESSAGES.far;
      drop(now());
      return (runs.get(lineage.run)?.count ?? 0) >= FOLLOW_UP_LIMITS.perRun ? FOLLOW_UP_MESSAGES.spent : null;
    },
    /** Counts one follow-up set; call only once it is stored. */
    spend(lineage: FollowUpLineage): void {
      const at = now();
      drop(at);
      runs.set(lineage.run, { count: (runs.get(lineage.run)?.count ?? 0) + 1, at });
      try {
        mkdirSync(dirname(file), { recursive: true });
        writeFileAtomic(file, JSON.stringify({ version: 1, runs: Object.fromEntries(runs) }, null, 2), { mode: 0o600 });
      } catch (error) {
        log(`follow-ups: could not save the count: ${String(error)}`);
      }
    },
  };
}

export type FollowUpBudget = ReturnType<typeof createFollowUpBudget>;

/** A turn's lineage, and whether a check-back's record carried it (then it counts even where the person's own rules let
 * the turn set one). */
export interface FollowUpFacts { lineage: FollowUpLineage; carried: boolean }

/**
 * Security invariant: the lineage a turn counts against, from the harness's records only. A check-back's own turn keeps
 * what its record carried. Work handed on counts against its root: when the person's own request started that root, or
 * a routine run (never an outside event's) is still running in the root's conversation. Otherwise a routine run working
 * in this conversation counts as itself. Anything else (a person's own turn, a guest, an outside event) has none.
 * `handedRoot` null: handed-on work whose running assignment or root is gone.
 */
export function followUpFacts(turn: {
  carried?: FollowUpLineage;
  handedRoot?: { id: string; personStarted: boolean; run: { id: string; outside: boolean } | null } | null;
  run: { id: string; outside: boolean } | null;
}): FollowUpFacts | null {
  if (turn.carried) return { lineage: turn.carried, carried: true };
  const routine = (run: { id: string; outside: boolean } | null): FollowUpFacts | null =>
    run && !run.outside ? { lineage: { run: `routine:${run.id}`, level: 0 }, carried: false } : null;
  if (turn.handedRoot === null) return null;
  if (turn.handedRoot) return turn.handedRoot.personStarted ? { lineage: { run: `handoff:${turn.handedRoot.id}`, level: 0 }, carried: false } : routine(turn.handedRoot.run);
  return routine(turn.run);
}

type FollowUpRun = { id: string; outside: boolean } | null;
/** followUpFacts for a turn, read from the host's records: the request it continues, its handed assignment's root, and the
 * routine run working in a conversation. An outside runtime's turn has none. `run` marks a wait's own follow-up run
 * outside too: it is no scheduled routine, so it never opens a fresh count (that would let waits chain without end). */
export function createTurnFollowUp(deps: {
  run: (threadId: string) => FollowUpRun;
  assignment: (turn: { roomHandoffId?: string; generation: string }) => string | undefined;
  node: (id: string) => { id: string; rootId?: string; threadId: string; origin?: { kind: string } } | undefined;
  request: (threadId: string) => { followUp?: FollowUpLineage; stopped?: boolean; generations: ReadonlySet<string> } | undefined;
}) {
  return (turn: { threadId: string; generation: string; depth: number; roomHandoffId?: string; externalRuntime?: unknown }): FollowUpFacts | null => {
    if (turn.externalRuntime) return null;
    const handed = Boolean(turn.roomHandoffId) || turn.depth > 0, request = deps.request(turn.threadId);
    const assignment = handed ? deps.assignment(turn) : undefined;
    const root = assignment ? deps.node(deps.node(assignment)?.rootId ?? "") : undefined;
    return followUpFacts({
      carried: !handed && request?.followUp && !request.stopped && request.generations.has(turn.generation) ? request.followUp : undefined,
      handedRoot: handed ? root ? { id: root.id, personStarted: root.origin?.kind === "user", run: deps.run(root.threadId) } : null : undefined,
      run: deps.run(turn.threadId),
    });
  };
}

/** The lineage a new follow-up counts against: a carried one always; a run's own only where the person's rules refuse. */
export function countedLineage(followUp: FollowUpFacts | null | undefined, personRefusal: string | null): FollowUpLineage | null {
  return followUp && (followUp.carried || personRefusal) ? followUp.lineage : null;
}

/** The lineage a request carries: a check-back turn's own (`null`: it carries none, and never takes an earlier one's),
 * else the one `kept` from the same request it continues. */
export function requestFollowUp(own: FollowUpLineage | null | undefined, kept: FollowUpLineage | undefined): { followUp?: FollowUpLineage } {
  const followUp = own === undefined ? kept : own;
  return followUp ? { followUp } : {};
}
