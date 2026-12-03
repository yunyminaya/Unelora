// Apps no bot works on the person's own computer, whatever its approval level. Security: it stops the screen tools by the
// app they name or the process they aim at; a click by bare screen position names neither, and a shell is not covered.
import { execFileSync } from "node:child_process";
import { readlinkSync } from "node:fs";

/** In force until config.json's `blockedApps` says otherwise: where passwords and their keys live. */
export const DEFAULT_BLOCKED_APPS: readonly string[] = [
  "Passwords", "com.apple.Passwords", "Keychain Access", "com.apple.keychainaccess", "1Password", "com.1password.1password",
  "Bitwarden", "com.bitwarden.desktop", "LastPass", "Dashlane", "KeePassXC", "Proton Pass", "NordPass",
];

const MAX_TARGET = 600;

function processPath(pid: number): string | undefined {
  if (process.platform === "win32") return undefined;
  try {
    // Linux ps names the main thread, which a program may rename; its executable is what it is.
    if (process.platform === "linux") return readlinkSync(`/proc/${pid}/exe`);
    return execFileSync("/bin/ps", ["-p", String(pid), "-o", "comm="], { encoding: "utf8", timeout: 1_000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] }).trim() || undefined;
  } catch {
    return undefined;
  }
}

/** Every name a screen call gives for the app it acts on, one per line; empty when it names none. */
export function callTargets(frame: unknown, pathOf: (pid: number) => string | undefined = processPath): string {
  const params = (frame as { params?: { name?: unknown; arguments?: Record<string, unknown> } } | null)?.params;
  const args = params?.arguments;
  if (!args || typeof args !== "object") return "";
  const names = [args.bundle_id, args.app, args.app_name, ...(params?.name === "launch_app" ? [args.name, args.path] : [])].filter((one): one is string => typeof one === "string");
  const pid = Number(args.pid);
  const path = Number.isInteger(pid) && pid > 0 ? pathOf(pid) : undefined;
  return [...names, ...(path ? [path] : [])].map((one) => one.replace(/\s+/gu, " ").trim()).filter(Boolean).join("\n").slice(0, MAX_TARGET);
}

const plain = (name: string): string => name.trim().toLowerCase().replace(/\.(?:app|exe)$/u, "");

/** The blocked app a call aims at, or nothing. */
export function blockedTarget(targets: string | null | undefined, blocked: readonly string[] = DEFAULT_BLOCKED_APPS): string | undefined {
  if (!targets) return undefined;
  const parts = new Set(targets.split("\n").flatMap((target) => [target, ...target.split(/[/\\]/u)]).map(plain));
  return blocked.find((app) => plain(app) && parts.has(plain(app)));
}

export const blockedAppText = (app: string): string =>
  `${app} is closed to bots on this computer, so this call was NOT performed. Do not try another way in. Tell the person what you needed there and let them do that step.`;
