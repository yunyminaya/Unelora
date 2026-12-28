/** How long a model the provider said does not exist is handed back unstarted when the bot has a backup. */
export const MISSING_MODEL_MS = 60 * 60_000;
const MISSING_MODEL = /model_not_found|model[^.]{0,60}(?:not (?:be )?found|does not exist|may not exist|no longer)|(?:unknown|invalid|no such) model/i;

/** A 404 whose body says the model is gone, as opposed to a wrong URL. */
export function saysModelMissing(status: number, body: string): boolean {
  return status === 404 && MISSING_MODEL.test(body);
}

/** The models one provider instance said are gone, each until its hour is up. */
export class MissingModels {
  private readonly until = new Map<string, number>();
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  note(model: string, status: number, body: string): void {
    if (saysModelMissing(status, body)) this.until.set(model, this.now() + MISSING_MODEL_MS);
  }

  has(model: string): boolean {
    return (this.until.get(model) ?? 0) > this.now();
  }
}
