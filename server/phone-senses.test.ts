import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { createPhoneSenses, sensesSchema, SENSES_FRESH_MS } from "./phone-senses.ts";

const dataDir = mkdtempSync(join(tmpdir(), "omb-senses-"));
afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

it("says the same words until a new reading arrives, then nothing once it is old", () => {
  const at = Date.UTC(2026, 11, 17, 13, 30);
  let now = at;
  const senses = createPhoneSenses({ dataDir, now: () => now });
  senses.record(sensesSchema.parse({ at: new Date(at).toISOString(), device: "phone", battery: { percent: 85, charging: true } }));
  const first = senses.prompt();
  expect(first).toContain('"percent":85');
  now = at + 45 * 60_000;
  expect(senses.prompt()).toBe(first);
  now = at + SENSES_FRESH_MS + 1;
  expect(senses.prompt()).toBe("");
});
