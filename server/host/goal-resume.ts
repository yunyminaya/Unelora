// Resuming a room's goal run from its card: the run picks up at the turn it reached, as a new turn operation.
import { roomTurnMembers } from "../room-routing-members.ts";
import type { BotRecord, GroupRecord, Store } from "../store.ts";
import { userErrorThrown } from "../user-errors.ts";
import type { LiveGoalRun } from "./goal-cards.ts";

export const GOAL_PAUSED_BY_RESTART = "Unelora restarted during this goal. Resume to carry on from the turn it reached.";
export const GOAL_STEP_PAUSED_BY_RESTART = "The goal run this step belonged to was paused by the restart; resume it from its card.";

interface ResumableOperation { threadId: string; cancelled: boolean; goalRun?: LiveGoalRun }

export function createGroupGoalResume<Operation extends ResumableOperation>(deps: {
  store: Pick<Store, "group" | "groupTaskByThread" | "bot">;
  operations: (groupId: string) => Iterable<Operation>;
  roomHeld: (group: GroupRecord, botId: string) => boolean;
  botHeld: (botId: string) => boolean;
  resume: (threadId: string, runId: string, leads: (coordinatorBotId: string) => boolean) => { run: LiveGoalRun; firstNote: string } | null;
  begin: (groupId: string, threadId: string) => Operation;
  queues: Map<string, Promise<void>>;
  run: (args: { groupId: string; threadId: string; coordinator: BotRecord; members: BotRecord[]; operation: Operation; firstNote: string }) => Promise<void>;
  finish: (groupId: string, operation: Operation) => void;
}) {
  /** Picks a paused room goal, or one at its turn limit, up again from its card at the turn it reached. A stored goal line
   * cannot prove who wrote it, so the resumed run is never a person's own request. */
  return function resumeGroupGoal(groupId: string, threadId: string, runId: string): void {
    const { store } = deps;
    const group = store.group(groupId);
    if (!group) throw Object.assign(new Error("no such group"), { status: 404 });
    if (group.dm ? group.threadId !== threadId : !store.groupTaskByThread(group.id, threadId)) throw Object.assign(new Error("no such room task"), { status: 404 });
    if ([...deps.operations(groupId)].some((operation) => operation.threadId === threadId && !operation.cancelled && operation.goalRun && !operation.goalRun.finished)) {
      throw Object.assign(userErrorThrown("serverError.goal.alreadyRunning"), { status: 409 });
    }
    const members = group.memberIds.map((id) => store.bot(id)).filter((bot): bot is NonNullable<typeof bot> => Boolean(bot));
    const { goalMembers } = roomTurnMembers(members, (member) => deps.roomHeld(group, member.id), (member) => deps.botHeld(member.id));
    const resumed = deps.resume(threadId, runId, (coordinatorBotId) => goalMembers.some((member) => member.id === coordinatorBotId));
    const coordinator = goalMembers.find((member) => member.id === resumed?.run.coordinatorBotId);
    if (!resumed || !coordinator) throw Object.assign(userErrorThrown("serverError.goal.notResumable"), { status: 409 });
    const operation = deps.begin(groupId, threadId);
    operation.goalRun = resumed.run;
    const next = (deps.queues.get(threadId) ?? Promise.resolve()).then(async () => {
      if (operation.cancelled) return;
      await deps.run({ groupId, threadId, coordinator, members, operation, firstNote: resumed.firstNote });
    });
    const tracked = next.finally(() => deps.finish(groupId, operation));
    deps.queues.set(threadId, tracked.catch(() => {}));
  };
}
