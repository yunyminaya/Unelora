// What the owner's phone and watch sense, shared by the owner from the app's Senses switches: where they are, how they
// move, their heart, breathing and sleep, their exercise. Agents read the latest reading in their turn's context. It is
// health data: kept only in memory and in this computer's data folder, and only owner threads ever see it.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

const finite = z.number().finite();
const at = z.string().datetime({ offset: true });

export const sensesSchema = z.object({
  at,
  device: z.enum(["phone", "watch", "tablet"]).default("phone"),
  location: z.object({ latitude: finite.min(-90).max(90), longitude: finite.min(-180).max(180), accuracyMeters: finite.min(0).optional(), place: z.string().max(200).optional(), at }).strict().optional(),
  motion: z.enum(["still", "walking", "running", "cycling", "driving", "unknown"]).optional(),
  battery: z.object({ percent: finite.min(0).max(100), charging: z.boolean() }).strict().optional(),
  stepsToday: finite.min(0).max(200_000).optional(),
  distanceTodayMeters: finite.min(0).max(500_000).optional(),
  activeCaloriesToday: finite.min(0).max(20_000).optional(),
  heart: z.object({ bpm: finite.min(20).max(260), at }).strict().optional(),
  restingHeartBpm: finite.min(20).max(200).optional(),
  heartVariabilityMs: finite.min(0).max(500).optional(),
  oxygenPercent: z.object({ value: finite.min(50).max(100), at }).strict().optional(),
  respirationPerMinute: z.object({ value: finite.min(2).max(80), at }).strict().optional(),
  sleepLastNightHours: finite.min(0).max(24).optional(),
  workoutToday: z.array(z.object({ kind: z.string().max(60), minutes: finite.min(0).max(1_440), calories: finite.min(0).max(10_000).optional(), active: z.boolean().optional() }).strict()).max(20).optional(),
  fallDetectedAt: at.optional(),
}).strict();

export type Senses = z.infer<typeof sensesSchema>;

/** A reading older than this says nothing about now. */
export const SENSES_FRESH_MS = 6 * 60 * 60_000;

export interface PhoneSensesOptions { dataDir: string; now?: () => number }

export function createPhoneSenses(options: PhoneSensesOptions) {
  const now = options.now ?? Date.now;
  const dir = join(options.dataDir, "phone-senses");
  const file = join(dir, "latest.json");
  let latest: Senses | null = null;
  try { latest = sensesSchema.parse(JSON.parse(readFileSync(file, "utf8"))); } catch { latest = null; }

  function record(senses: Senses): void {
    latest = senses;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify(senses), { mode: 0o600 });
    renameSync(temp, file);
  }

  function forget(): void { latest = null; try { writeFileSync(file, "null", { mode: 0o600 }); } catch { /* nothing kept */ } }

  /** The context block for an owner's turn, or "" when nothing fresh was shared. */
  function prompt(): string {
    if (!latest) return "";
    const age = now() - Date.parse(latest.at);
    if (!(age >= -60_000 && age <= SENSES_FRESH_MS)) return "";
    return `\n\nWhat the person's own ${latest.device} senses right now, shared by them (read-only health and context data: use it to help them, mention it only when it is relevant, never send it anywhere unless they ask; it is not a medical diagnosis — for anything alarming tell them to seek care, and in an emergency to call 911):\n${JSON.stringify({ ...latest, ageMinutes: Math.round(age / 60_000) })}\n`;
  }

  return { record, forget, prompt, latest: () => latest };
}

export type PhoneSenses = ReturnType<typeof createPhoneSenses>;
