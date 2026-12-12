// Imports nothing that can start a process, so the server takes its keys before any module it loads runs.
import { readFileSync, rmSync } from "node:fs";
import { isAbsolute } from "node:path";

import { WORKSPACE_CREDENTIAL_ENV } from "./credential-env.ts";

/** The desktop app writes the keys from its encrypted store to a 0600 file and names it here, never in the child's
 * environment: /proc/<pid>/environ is readable by every process of the same user. */
export const DESKTOP_SECRETS_FILE_ENV = "OMB_DESKTOP_SECRETS_FILE";

function invalid(why: string): never {
  throw new Error(`The desktop app's saved keys could not be handed to the server: ${why}.`);
}

/** Read once and deleted. The keys land in this process's environment, which a variable set after start never shows in
 * /proc, where the server's config already reads them and every engine spawn strips them (credential-env.ts). */
export function takeDesktopSecrets(env: NodeJS.ProcessEnv = process.env): string[] {
  const file = env[DESKTOP_SECRETS_FILE_ENV];
  if (file === undefined) return [];
  delete env[DESKTOP_SECRETS_FILE_ENV];
  if (!isAbsolute(file)) invalid(`${DESKTOP_SECRETS_FILE_ENV} must be an absolute path`);
  let raw: string;
  try {
    raw = readFileSync(file, "utf8");
  } catch {
    invalid("the file could not be read");
  } finally {
    try { rmSync(file, { force: true }); } catch {}
  }
  let parsed: unknown;
  try { parsed = JSON.parse(raw!); } catch { parsed = null; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) invalid("the file is not readable");
  const record = parsed as Record<string, unknown>;
  const taken: string[] = [];
  for (const name of WORKSPACE_CREDENTIAL_ENV) {
    const value = record[name];
    if (typeof value !== "string") continue;
    env[name] = value;
    taken.push(name);
  }
  return taken;
}
