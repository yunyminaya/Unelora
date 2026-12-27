import type { DirectApply } from "./direct-apply.ts";
import { learnSource } from "./skill-learn.ts";
import { REVIEW_SOURCE, type ReviewChange } from "./skill-review.ts";
import { stageSkillWrite } from "./skills.ts";
import type { BotRecord } from "./store.ts";

type Staged = Exclude<ReturnType<typeof stageSkillWrite>, { error: string }>;
type Applied = { ok: true } | { ok: false; error: string };

export interface ReviewApplyDeps {
  bot: (botId: string) => BotRecord | undefined | null;
  /** How this conversation may save skill changes without asking; null when it may not. */
  direct: (botId: string, threadId: string) => DirectApply | null;
  editable: (botId: string, name: string) => boolean;
  updateInPlace: (bot: BotRecord, threadId: string, change: ReviewChange, direct: DirectApply) => Applied;
  save: (bot: BotRecord, threadId: string, staged: Staged, direct: DirectApply) => object;
  propose: (botId: string, threadId: string, staged: Staged) => void;
}

/** Saves a review's change with its receipt, or puts a proposed one on a card for the person to accept. */
export function createReviewApply(deps: ReviewApplyDeps) {
  return (botId: string, threadId: string, change: ReviewChange): Applied => {
    const bot = deps.bot(botId);
    if (!bot) return { ok: false, error: "unknown bot" };
    const direct = deps.direct(botId, threadId);
    if (!direct && !change.propose) return { ok: false, error: "this conversation cannot apply skill changes without review" };
    if (direct && change.action === "update" && deps.editable(botId, change.name)) return deps.updateInPlace(bot, threadId, change, direct);
    const staged = stageSkillWrite(botId, {
      action: change.action,
      targetName: change.action === "update" ? change.name : undefined,
      files: [{ path: "SKILL.md", content: change.skillMd }],
      gist: change.gist || undefined,
      source: learnSource(REVIEW_SOURCE),
    });
    if ("error" in staged) return { ok: false, error: staged.error };
    if (change.propose || !direct) {
      deps.propose(botId, threadId, staged);
      return { ok: true };
    }
    const applied = deps.save(bot, threadId, staged, direct);
    return "error" in applied ? { ok: false, error: String(applied.error) } : { ok: true };
  };
}
