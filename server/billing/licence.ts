// The licence the account server issues for this installation lands in <data>/license.key, where license-source.ts reads
// it and enterprise.ts applies it without a restart. A licence is only ever added or replaced here, never deleted: an
// answer with none, or no answer, leaves the file as it is.
import { rename, unlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";

import { LICENSE_REREAD_MS, licenseFilePath, MAX_LICENSE_BYTES, readLicenseFile } from "../license-source.ts";

const LICENCE_SHAPE = /^omb1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/u;

export type LicenceSync = "written" | "same" | "none";

export function isLicenceText(value: string): boolean {
  return value.length <= MAX_LICENSE_BYTES && LICENCE_SHAPE.test(value);
}

/** Writes `licence` to license.key when it differs from what is there: a temporary file beside it, then a rename. */
export async function keepLicence(dataDir: string, licence: string | null): Promise<LicenceSync> {
  const key = licence?.trim() ?? "";
  if (!key || !isLicenceText(key)) return "none";
  const held = await readLicenseFile(dataDir);
  if (held.state === "present" && held.key === key) return "same";
  const path = licenseFilePath(dataDir);
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${key}\n`, { mode: 0o600, flag: "wx" });
    await rename(temporary, path);
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw error;
  }
  return "written";
}

export interface LicenceTimerOptions {
  /** One sync; throws when the account server can't be reached. */
  sync(): Promise<unknown>;
  /** Whether to ask at all: false until the owner has used billing on this installation. */
  wanted(): boolean;
  log?(line: string): void;
  intervalMs?: number;
  /** The first ask after start, so a licence renewed while the server was off arrives without waiting an hour. */
  firstMs?: number;
}

/** Asks a minute after start, then hourly while the server runs. An unreachable account server is said once, until a sync works again. Its timer
 * never keeps the process alive. */
export function startLicenceTimer(options: LicenceTimerOptions): { stop(): void; tick(): Promise<void> } {
  const log = options.log ?? ((line: string) => console.warn(line));
  let quiet = false;
  let running = false;
  const tick = async () => {
    if (running || !options.wanted()) return;
    running = true;
    try {
      await options.sync();
      quiet = false;
    } catch (error) {
      if (!quiet) log(`billing: the account server can't be reached; trying again in an hour (${error instanceof Error ? error.message : String(error)})`);
      quiet = true;
    } finally {
      running = false;
    }
  };
  const first = setTimeout(() => { void tick(); }, options.firstMs ?? 60_000);
  first.unref?.();
  const timer = setInterval(() => { void tick(); }, options.intervalMs ?? LICENSE_REREAD_MS);
  timer.unref?.();
  return { stop: () => { clearTimeout(first); clearInterval(timer); }, tick };
}
