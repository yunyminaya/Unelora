import type { ServerTextParams } from "./server-text.ts";
/** Durable progress receipt for one goal-driven channel run. */
export type GroupGoalRunStatus =
  | "working"
  | "completed"
  | "needs-input"
  | "blocked"
  | "limit-reached"
  /** The operator (or a guard) parked the run. */
  | "paused"
  | "stopped"
  | "failed";

/** Why a `paused` run stopped: the person, no progress, its budget, a restart or other infrastructure, or a blocker. */
export type GroupGoalPauseReason = "user" | "no-progress" | "budget" | "infra" | "blocked";

export interface GroupGoalRunCardData {
  runId: string;
  goal: string;
  status: GroupGoalRunStatus;
  coordinatorBotId: string;
  coordinatorName: string;
  turnCount: number;
  maxTurns: number;
  detail?: string;
  /** Fixed detail words, used only while they reconstruct the stored English. */
  detailCode?: string;
  detailParams?: ServerTextParams;
  startedAt: number;
  finishedAt?: number;
  pauseReason?: GroupGoalPauseReason;
  /** The person can pick the run up from its card: Resume after a pause, Continue past the turn limit. */
  resumable?: boolean;
}
