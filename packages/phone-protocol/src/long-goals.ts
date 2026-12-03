export const LONG_GOAL_CATEGORIES = ["work", "money", "health", "learning", "relationships", "home", "other"] as const;
export type LongGoalCategory = (typeof LONG_GOAL_CATEGORIES)[number];

export const LONG_GOAL_LEVELS = ["prepare", "ask", "allowed"] as const;
/** What a bot may send while it works on a goal by itself. `prepare`: nothing. `ask`: each send waits for a yes.
 * `allowed`: only what the person already allowed goes out without asking. */
export type LongGoalLevel = (typeof LONG_GOAL_LEVELS)[number];

/** `proposed`: the bot's own idea; nothing runs until the person starts it. `asking`: it waits for the person's answer. `stalled`: the bot kept waking without moving it. */
export type LongGoalStatus = "proposed" | "active" | "asking" | "stalled" | "paused" | "done" | "dropped";

export interface LongGoalStep {
  at: number;
  kind: "created" | "progress" | "asked" | "answered" | "paused" | "resumed" | "stalled" | "done" | "dropped" | "down" | "up" | "tried" | "learned" | "proposed" | "checked" | "failed";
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
  /** Missing means `allowed`. */
  level?: LongGoalLevel;
  /** When the bot next works on it by itself, epoch ms; missing while it does not. */
  nextAt?: number;
  /** Its own plan, in order. */
  plan?: { text: string; done: boolean }[];
  /** What it is trying now and how it will tell whether that helped. */
  trial?: { text: string; at: number };
  /** What its trials taught, newest last. */
  lessons?: string[];
  history: LongGoalStep[];
  createdAt: number;
  updatedAt: number;
}

export const LONG_GOAL_LIMITS = { perBot: 20, history: 100, minHours: 1, maxHours: 24 * 14, idleWakes: 3, options: 4, lessons: 12, plan: 8, proposed: 3, wakesPerDay: 8 } as const;
