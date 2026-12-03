export const LONG_GOAL_CATEGORIES = ["work", "money", "health", "learning", "relationships", "home", "other"] as const;
export type LongGoalCategory = (typeof LONG_GOAL_CATEGORIES)[number];

/** `asking`: it waits for the person's answer. `stalled`: the bot kept waking without moving it. */
export type LongGoalStatus = "active" | "asking" | "stalled" | "paused" | "done" | "dropped";

export interface LongGoalStep {
  at: number;
  kind: "created" | "progress" | "asked" | "answered" | "paused" | "resumed" | "stalled" | "done" | "dropped" | "down" | "up";
  text?: string;
}

/** One goal a bot moves forward over days, as `GET /api/bots/:id/goals` returns it. */
export interface LongGoal {
  id: string;
  botId: string;
  threadId: string;
  title: string;
  /** What being finished looks like. */
  outcome: string;
  category: LongGoalCategory;
  parentId?: string;
  status: LongGoalStatus;
  /** 0 to 100, as the bot last judged it. */
  progress: number;
  nextStep?: string;
  question?: { text: string; options: string[]; at: number };
  /** A public https address checked every few minutes; `down` since it stopped answering, epoch ms. */
  watch?: { url: string; down?: number };
  everyHours: number;
  /** When the bot next works on it by itself, epoch ms; missing while it does not. */
  nextAt?: number;
  history: LongGoalStep[];
  createdAt: number;
  updatedAt: number;
}

export const LONG_GOAL_LIMITS = { perBot: 20, history: 100, minHours: 4, maxHours: 24 * 14, idleWakes: 3, options: 4 } as const;
