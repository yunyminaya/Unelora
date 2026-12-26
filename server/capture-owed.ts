import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { writeFileAtomic } from "./atomic.ts";
import { DATA_DIR } from "./config.ts";
import type { CaptureBatch } from "./memory-capture.ts";

export const MAX_PENDING_THREADS = 200;
const MAX_TURNS_PER_THREAD = 60;

interface OwedThread {
  botId: string;
  threadId: string;
  turnIds: string[];
  /** Capture calls that failed since one last succeeded. */
  tries?: number;
}

const owedPath = () => join(DATA_DIR, "memory-capture-pending.json");
const keyOf = (botId: string, threadId: string) => `${botId}\n${threadId}`;

function readOwed(): OwedThread[] {
  try {
    const parsed = JSON.parse(readFileSync(owedPath(), "utf8")) as { batches?: unknown };
    if (!Array.isArray(parsed?.batches)) return [];
    return (parsed.batches as Partial<OwedThread>[])
      .filter((one) => one && typeof one.botId === "string" && typeof one.threadId === "string" && Array.isArray(one.turnIds))
      .map((one) => ({
        botId: one.botId!,
        threadId: one.threadId!,
        turnIds: one.turnIds!.filter((id): id is string => typeof id === "string"),
        ...(Number.isSafeInteger(one.tries) && one.tries! > 0 ? { tries: one.tries! } : {}),
      }));
  } catch {
    return [];
  }
}

/** The finished turns no capture has read yet, by id and never their words. On disk from the moment a turn ends until
 * its capture is done, so a killed server or a model that does not answer loses none of them. */
export class OwedTurns {
  private threads: Map<string, OwedThread> | undefined;

  private all(): Map<string, OwedThread> {
    return (this.threads ??= new Map(readOwed().map((one) => [keyOf(one.botId, one.threadId), one])));
  }

  private save(): void {
    const all = this.all();
    for (const key of [...all.keys()].slice(0, Math.max(0, all.size - MAX_PENDING_THREADS))) all.delete(key);
    try {
      if (all.size) {
        mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
        writeFileAtomic(owedPath(), `${JSON.stringify({ batches: [...all.values()] })}\n`, { mode: 0o600 });
      } else rmSync(owedPath(), { force: true });
    } catch (error) {
      console.warn(`memory upkeep: could not save which turns are still to be read: ${(error as Error).message}`);
    }
  }

  list(): readonly OwedThread[] {
    return [...this.all().values()];
  }

  add(botId: string, threadId: string, turnId: string): void {
    const key = keyOf(botId, threadId);
    const owed = this.all().get(key) ?? { botId, threadId, turnIds: [] };
    if (owed.turnIds.includes(turnId)) return;
    owed.turnIds = [...owed.turnIds, turnId].slice(-MAX_TURNS_PER_THREAD);
    this.all().set(key, owed);
    this.save();
  }

  holds({ botId, threadId, turns }: CaptureBatch): boolean {
    const owed = this.all().get(keyOf(botId, threadId));
    return Boolean(owed) && turns.some((turn) => turn.turnId !== undefined && owed!.turnIds.includes(turn.turnId));
  }

  tries({ botId, threadId }: CaptureBatch): number {
    return this.all().get(keyOf(botId, threadId))?.tries ?? 0;
  }

  failed(batch: CaptureBatch): number {
    const owed = this.all().get(keyOf(batch.botId, batch.threadId));
    if (!owed) return 0;
    owed.tries = (owed.tries ?? 0) + 1;
    this.save();
    return owed.tries;
  }

  settle(botId: string, threadId: string, turnIds: readonly (string | undefined)[]): void {
    const key = keyOf(botId, threadId);
    const owed = this.all().get(key);
    if (!owed) return;
    const left = owed.turnIds.filter((id) => !turnIds.includes(id));
    if (left.length === owed.turnIds.length) return;
    if (left.length) this.all().set(key, { botId, threadId, turnIds: left });
    else this.all().delete(key);
    this.save();
  }

  dropBot(botId: string): void {
    const all = this.all();
    const before = all.size;
    for (const [key, owed] of all) if (owed.botId === botId) all.delete(key);
    if (all.size !== before) this.save();
  }
}
