import { createHash } from "node:crypto";

const REMEMBER_MS = 10 * 60_000;
const MAX_REMEMBERED = 100;

/** `null` means no answer: too busy or unreachable. */
export type AsksPermission = (headers: Record<string, string>) => Promise<boolean | null>;

/**
 * Lets a session that was allowed keep speaking while Unelora is too busy to say so again. Each use asks again
 * without waiting, so a refusal ends it at the next sentence, and silence ends it ten minutes after the last yes.
 */
export class RememberedPermission {
  private readonly allowedAt = new Map<string, number>();
  private readonly asking = new Map<string, Promise<boolean>>();
  private readonly ask: AsksPermission;
  private readonly now: () => number;

  constructor(ask: AsksPermission, now: () => number = Date.now) {
    this.ask = ask;
    this.now = now;
  }

  async allows(headers: Record<string, string>): Promise<boolean> {
    const session = createHash("sha256").update(JSON.stringify(Object.entries(headers).sort())).digest("hex");
    const answer = this.check(session, headers);
    const last = this.allowedAt.get(session);
    return last !== undefined && this.now() - last < REMEMBER_MS ? true : answer;
  }

  private check(session: string, headers: Record<string, string>): Promise<boolean> {
    const running = this.asking.get(session);
    if (running) return running;
    const answer = this.ask(headers).catch(() => null).then((allowed) => {
      if (allowed) this.remember(session);
      else if (allowed === false) this.allowedAt.delete(session);
      return allowed === true;
    }).finally(() => this.asking.delete(session));
    this.asking.set(session, answer);
    return answer;
  }

  private remember(session: string): void {
    this.allowedAt.delete(session);
    this.allowedAt.set(session, this.now());
    if (this.allowedAt.size > MAX_REMEMBERED) this.allowedAt.delete(this.allowedAt.keys().next().value!);
  }
}
