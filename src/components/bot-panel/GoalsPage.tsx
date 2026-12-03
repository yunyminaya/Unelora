import { useCallback, useEffect, useState } from "react";

import { intlLocale, t } from "@/lib/i18n";
import { listenLiveFrames } from "@/lib/live-events";
import type { LocaleKey } from "@/locales";
import { api, openBotThread, type Bot } from "@/state/store";
import { useStoreDispatch } from "@/state/store-select";
import type { LongGoal, LongGoalStep } from "../../../shared/long-goals";
import { buttonCls, Card, ColRow, LinkRow, NoteRow, TrashButton } from "./rows";

const STATUS: Record<LongGoal["status"], LocaleKey> = {
  active: "goalsPage.status.active", asking: "goalsPage.status.asking", stalled: "goalsPage.status.stalled",
  paused: "goalsPage.status.paused", done: "goalsPage.status.done", dropped: "goalsPage.status.dropped",
};
const STEP: Record<LongGoalStep["kind"], LocaleKey> = {
  created: "goalsPage.step.created", progress: "goalsPage.step.progress", asked: "goalsPage.step.asked", answered: "goalsPage.step.answered",
  resumed: "goalsPage.step.resumed", paused: "goalsPage.status.paused", stalled: "goalsPage.status.stalled", done: "goalsPage.status.done", dropped: "goalsPage.status.dropped",
  down: "goalsPage.step.down", up: "goalsPage.step.up",
};
const ended = (goal: LongGoal) => goal.status === "done" || goal.status === "dropped";

function GoalRow({ goal, change, remove, open, answer }: { goal: LongGoal; change: (status: "paused" | "active" | "dropped") => void; remove: () => void; open: () => void; answer: (option: string) => void }) {
  const percent = Math.round(goal.progress);
  const detail = goal.question?.text ?? (goal.nextStep && !ended(goal) ? t("goalsPage.next", { step: goal.nextStep }) : goal.outcome);
  return (
    <ColRow data-panel-row={`goal:${goal.id}`}>
      <div className={goal.parentId ? "flex items-start gap-2 ps-4" : "flex items-start gap-2"}>
        <div className="min-w-0 flex-1">
          <div className="break-words text-[14px] font-medium text-ink">{goal.title}</div>
          <div className={goal.status === "asking" ? "text-[13px] text-warning" : "text-[13px] text-ink-secondary"}>{t(STATUS[goal.status])}</div>
          <div className="break-words text-[13px] text-ink-secondary">{detail}</div>
          {goal.watch && <div className={goal.watch.down ? "break-words text-[13px] text-warning" : "break-words text-[13px] text-ink-secondary"}>{t(goal.watch.down ? "goalsPage.siteDown" : "goalsPage.siteUp", { site: new URL(goal.watch.url).host })}</div>}
          {goal.question && goal.question.options.length > 0 && (
            <div className="mt-2 flex flex-col items-start gap-2">{[...new Set(goal.question.options)].map((option) => <button key={option} type="button" className={`${buttonCls} !h-auto max-w-full whitespace-normal py-1.5 break-words text-start`} onClick={() => answer(option)}>{option}</button>)}</div>
          )}
        </div>
        <span className="shrink-0 text-[13px] text-ink-secondary">{t("goalsPage.progress", { percent })}</span>
        <TrashButton label={t("goalsPage.remove", { goal: goal.title })} onClick={remove} />
      </div>
      <progress className="h-1 w-full appearance-none overflow-hidden rounded-full bg-ink-secondary/25 [&::-moz-progress-bar]:bg-accent [&::-webkit-progress-bar]:bg-transparent [&::-webkit-progress-value]:bg-accent" aria-label={t("goalsPage.progressLabel", { goal: goal.title })} max={100} value={percent} />
      <div className="flex flex-wrap gap-2">
        <button type="button" className={buttonCls} onClick={open}>{t("goalsPage.open")}</button>
        {goal.status !== "done" && (
          <button type="button" className={buttonCls} onClick={() => change(goal.status === "active" || goal.status === "asking" ? "paused" : "active")}>
            {t(goal.status === "active" || goal.status === "asking" ? "goalsPage.pause" : "goalsPage.resume")}
          </button>
        )}
      </div>
      <details>
        <summary className="cursor-pointer text-[13px] text-ink-secondary">{t("goalsPage.history")}</summary>
        <ol className="mt-1 flex flex-col gap-1 text-[13px] text-ink-secondary">
          {goal.history.toReversed().map((step) => (
            <li key={`${step.at}-${step.kind}`} className="break-words">
              <time dateTime={new Date(step.at).toISOString()}>{new Date(step.at).toLocaleDateString(intlLocale(), { day: "numeric", month: "short" })}</time>{" · "}{t(STEP[step.kind])}{step.text ? ` · ${step.text}` : ""}
            </li>
          ))}
        </ol>
      </details>
    </ColRow>
  );
}

/** Sub-goals follow their parent. */
export function inOrder(goals: readonly LongGoal[]): LongGoal[] {
  const ids = new Set(goals.map((goal) => goal.id));
  return goals.filter((goal) => !goal.parentId || !ids.has(goal.parentId)).flatMap((goal) => [goal, ...goals.filter((child) => child.parentId === goal.id)]);
}

export function GoalsPage({ bot }: { bot: Bot }) {
  const dispatch = useStoreDispatch();
  const [goals, setGoals] = useState<LongGoal[] | null>(null);
  const [problem, setProblem] = useState<LocaleKey | null>(null);
  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const answer = await api<{ goals: LongGoal[] }>(`/api/bots/${encodeURIComponent(bot.id)}/goals`, { signal });
      if (signal?.aborted) return;
      setGoals(answer.goals);
      setProblem(null);
    } catch {
      if (!signal?.aborted) setProblem("goalsPage.loadFailed");
    }
  }, [bot.id]);
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load, bot.busy]);
  useEffect(() => listenLiveFrames({ onFrame() {}, onMissedFrames() { void load(); } }), [load]);
  const act = async (request: Promise<unknown>) => {
    try {
      await request;
      await load();
    } catch {
      setProblem("goalsPage.saveFailed");
    }
  };
  const row = (goal: LongGoal) => (
    <GoalRow key={goal.id} goal={goal}
      change={(status) => void act(api(`/api/long-goals/${encodeURIComponent(goal.id)}`, { method: "PATCH", body: JSON.stringify({ status }) }))}
      remove={() => void act(api(`/api/long-goals/${encodeURIComponent(goal.id)}`, ended(goal) ? { method: "DELETE" } : { method: "PATCH", body: JSON.stringify({ status: "dropped" }) }))}
      answer={(option) => {
        dispatch({ type: "send", botId: bot.id, threadId: goal.threadId, text: `${goal.title}: ${option}` });
        openBotThread(dispatch, bot, goal.threadId, false);
      }}
      open={() => openBotThread(dispatch, bot, goal.threadId, false)} />
  );
  const open = inOrder((goals ?? []).filter((goal) => !ended(goal))), past = (goals ?? []).filter(ended);
  return (
    <>
      {problem && <Card><NoteRow tone="warn">{t(problem)}</NoteRow><LinkRow onClick={() => void load()}>{t("goalsPage.retry")}</LinkRow></Card>}
      {goals && goals.length === 0 && !problem && <Card><NoteRow>{t("goalsPage.empty", { name: bot.name })}</NoteRow></Card>}
      {open.length > 0 && <Card anchor="goals">{open.map(row)}</Card>}
      {past.length > 0 && <Card label={t("goalsPage.ended")} anchor="goals-ended">{past.map(row)}</Card>}
    </>
  );
}
