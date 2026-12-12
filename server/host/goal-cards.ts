import type { ServerText } from "../../shared/server-text.ts";
import { fittedLine } from "../routine-lines.ts";
// The goal run card: one receipt per run in the conversation it runs in, a room's or a one-on-one chat's.
import type { GroupGoalPauseReason, GroupGoalRunCardData, GroupGoalRunStatus } from "../../shared/group-goal-run.ts";
import { redactSecretsInText } from "../../shared/redact.ts";
import { GROUP_GOAL_MAX_TURNS, goalResumeNote, goalRunCanContinue } from "../group-goal-run.ts";
import { buildNotification, type Notification } from "../notify.ts";
import type { RoutineManager, RoutineRun } from "../routines.ts";
import type { BotRecord, Message, Store } from "../store.ts";
import { conversationLanguage, serverLine, type ServerLineKey } from "../server-lines.ts";

export interface LiveGoalRun {
  runId: string;
  cardMessageId: string;
  goal: string;
  coordinatorBotId: string;
  coordinatorName: string;
  turnCount: number;
  maxTurns: number;
  startedAt: number;
  finished: boolean;
}

export interface GoalCardDeps {
  store: Pick<Store, "appendMessage" | "bot" | "messagesFor" | "patchMessage">;
  routines(): Pick<RoutineManager, "finishGoalRun"> | null;
  notify(notification: Notification | null): void;
  routineSourceOwner(run: RoutineRun): { bot: BotRecord } | null;
  routineSourceThread(run: RoutineRun): string | null;
}

function detailFields(detail: string, text?: ServerText) {
  const { text: safe, codes } = fittedLine("attention", detail, text);
  return { detail: safe, detailCode: codes.attentionCode, detailParams: codes.attentionParams };
}

/** A goal card's text for clients that show no cards, by how the goal stands. */
const GOAL_STATE: Record<GroupGoalRunStatus, ServerLineKey> = {
  working: "server.teammates.goal.working",
  completed: "server.teammates.goal.completed",
  "needs-input": "server.teammates.goal.needsInput",
  blocked: "server.teammates.goal.blocked",
  "limit-reached": "server.teammates.goal.limitReached",
  paused: "server.teammates.goal.paused",
  stopped: "server.teammates.goal.stopped",
  failed: "server.teammates.goal.failed",
};

export function createGoalCards(deps: GoalCardDeps) {
  const { store } = deps;
  /** Once the app is shutting down a card keeps its working state, so the next start pauses the run instead of reading the teardown as its outcome. */
  let closed = false;

  function start(threadId: string, coordinator: Pick<BotRecord, "id" | "name" | "color">, goal: string, runId: string): LiveGoalRun {
    const startedAt = Date.now(), language = conversationLanguage(threadId);
    const detail = serverLine(language, "server.teammates.goalCoordinating", { bot: coordinator.name });
    const card = store.appendMessage(threadId, {
      role: "bot",
      kind: "goal.run",
      text: serverLine(language, "server.teammates.goal.working", { detail }),
      from: { botId: coordinator.id, name: coordinator.name, color: coordinator.color },
      goalRun: {
        runId,
        goal,
        status: "working",
        coordinatorBotId: coordinator.id,
        coordinatorName: coordinator.name,
        turnCount: 0,
        maxTurns: GROUP_GOAL_MAX_TURNS,
        detail,
        startedAt,
      },
    });
    return {
      runId,
      cardMessageId: card.id,
      goal,
      coordinatorBotId: coordinator.id,
      coordinatorName: coordinator.name,
      turnCount: 0,
      maxTurns: GROUP_GOAL_MAX_TURNS,
      startedAt,
      finished: false,
    };
  }

  /** `stillHere` is false once the conversation is gone: the routine still settles, the card is not touched. */
  function finish(
    threadId: string,
    run: LiveGoalRun | undefined,
    status: Exclude<GroupGoalRunStatus, "working">,
    detail: string,
    stillHere: () => boolean,
    text?: ServerText,
    pauseReason?: GroupGoalPauseReason,
  ): void {
    if (!run || run.finished || closed) return;
    run.finished = true;
    const finishedAt = Date.now();
    const safeDetail = redactSecretsInText(detail.trim()).slice(0, 500);
    const card: GroupGoalRunCardData = {
      runId: run.runId,
      goal: redactSecretsInText(run.goal),
      status,
      coordinatorBotId: run.coordinatorBotId,
      coordinatorName: redactSecretsInText(run.coordinatorName),
      turnCount: run.turnCount,
      maxTurns: run.maxTurns,
      ...detailFields(safeDetail, text),
      startedAt: run.startedAt,
      finishedAt,
      ...(status === "paused" ? { pauseReason: pauseReason ?? "user" } : {}),
      ...(status === "paused" || (status === "limit-reached" && goalRunCanContinue(run.maxTurns)) ? { resumable: true } : {}),
    };
    const routineRun = deps.routines()?.finishGoalRun(run.runId, status, safeDetail);
    // A scheduled team goal that stops to ask must never be filed as a quiet completion.
    if (routineRun?.status === "waiting") {
      const coordinator = store.bot(routineRun.botId);
      if (coordinator) {
        const notificationBot = deps.routineSourceOwner(routineRun)?.bot ?? coordinator;
        deps.notify(buildNotification(
          "question",
          notificationBot,
          deps.routineSourceThread(routineRun) ?? routineRun.threadId ?? threadId,
          safeDetail || `${routineRun.routineName} needs your input`,
          { avatarUrl: notificationBot.avatarUrl },
        ));
      }
    }
    if (routineRun?.status === "completed") {
      const coordinator = store.bot(routineRun.botId);
      if (coordinator) {
        const notificationBot = deps.routineSourceOwner(routineRun)?.bot ?? coordinator;
        deps.notify(buildNotification(
          "done",
          notificationBot,
          deps.routineSourceThread(routineRun) ?? routineRun.threadId ?? threadId,
          safeDetail || routineRun.routineName,
          { avatarUrl: notificationBot.avatarUrl },
        ));
      }
    }
    if (!stillHere()) return;
    store.patchMessage(threadId, run.cardMessageId, {
      text: serverLine(conversationLanguage(threadId), GOAL_STATE[status] ?? "server.teammates.goal.failed", { detail: card.detail || card.goal }),
      goalRun: card,
    });
  }

  function progress(threadId: string, run: LiveGoalRun | undefined, detail: string, text?: ServerText): void {
    if (!run || run.finished || closed) return;
    const safeDetail = redactSecretsInText(detail.trim()).slice(0, 500);
    const current = store.messagesFor(threadId).find((message: Message) => message.id === run.cardMessageId);
    const fields = detailFields(safeDetail, text);
    if (current?.goalRun?.status === "working" && current.goalRun.detail === safeDetail && current.goalRun.detailCode === fields.detailCode
      && JSON.stringify(current.goalRun.detailParams) === JSON.stringify(fields.detailParams)) return;
    store.patchMessage(threadId, run.cardMessageId, {
      text: serverLine(conversationLanguage(threadId), "server.teammates.goal.working", { detail: safeDetail || redactSecretsInText(run.goal) }),
      goalRun: {
        runId: run.runId,
        goal: redactSecretsInText(run.goal),
        status: "working",
        coordinatorBotId: run.coordinatorBotId,
        coordinatorName: redactSecretsInText(run.coordinatorName),
        turnCount: run.turnCount,
        maxTurns: run.maxTurns,
        ...fields,
        startedAt: run.startedAt,
      },
    });
  }

  /** Takes a paused run, or one at its turn limit, back to working on its own card, with the note for its first turn;
   * null when the card cannot be resumed or `leads` refuses its coordinator. */
  function resume(threadId: string, runId: string, leads: (coordinatorBotId: string) => boolean): { run: LiveGoalRun; firstNote: string } | null {
    const card = store.messagesFor(threadId).findLast((message: Message) => message.kind === "goal.run" && message.goalRun?.runId === runId);
    const stored = card?.goalRun;
    if (!card || !stored?.resumable || (stored.status !== "paused" && stored.status !== "limit-reached") || !leads(stored.coordinatorBotId)) return null;
    const maxTurns = stored.status === "limit-reached" ? stored.maxTurns + GROUP_GOAL_MAX_TURNS : stored.maxTurns;
    const run: LiveGoalRun = {
      runId,
      cardMessageId: card.id,
      goal: stored.goal,
      coordinatorBotId: stored.coordinatorBotId,
      coordinatorName: stored.coordinatorName,
      turnCount: stored.turnCount,
      maxTurns,
      startedAt: stored.startedAt,
      finished: false,
    };
    const detail = serverLine(conversationLanguage(threadId), "server.teammates.goalResuming", { bot: stored.coordinatorName });
    store.patchMessage(threadId, card.id, {
      text: serverLine(conversationLanguage(threadId), "server.teammates.goal.working", { detail }),
      goalRun: {
        runId,
        goal: stored.goal,
        status: "working",
        coordinatorBotId: stored.coordinatorBotId,
        coordinatorName: stored.coordinatorName,
        turnCount: stored.turnCount,
        maxTurns,
        detail,
        startedAt: stored.startedAt,
      },
    });
    return { run, firstNote: goalResumeNote(stored.status) };
  }

  return { start, finish, progress, resume, close: () => { closed = true; } };
}

export type GoalCards = ReturnType<typeof createGoalCards>;
