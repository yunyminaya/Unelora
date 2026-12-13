// Where the bots' computers run, for the Chief's advice on how many bots to use at once (server/chief-of-staff.ts).
import { totalmem } from "node:os";

import { localReservedBytes } from "./container-limits.ts";

export interface ComputersHost { bytes: number; reservedBytes: number }

/** Each VPS's total memory as Docker last reported it (server/vps-desktop-memory.ts), by SSH alias. */
const vpsMemory = new Map<string, number>();

export function noteVpsMemory(alias: string | undefined, bytes: number | null): void {
  if (alias && bytes !== null && Number.isFinite(bytes) && bytes > 0) vpsMemory.set(alias, bytes);
}

/** With a VPS in play, the smallest one Unelora has measured, or null until one has been (no advice beats wrong
 * advice); otherwise this machine, less the speech server beside it. */
export function computersHost(
  vpsAliases: readonly string[], local: number = totalmem(), env: NodeJS.ProcessEnv = process.env, measured: ReadonlyMap<string, number> = vpsMemory,
): ComputersHost | null {
  if (vpsAliases.length > 0) {
    const known = vpsAliases.map((alias) => measured.get(alias)).filter((bytes): bytes is number => bytes !== undefined);
    return known.length > 0 ? { bytes: Math.min(...known), reservedBytes: 0 } : null;
  }
  return { bytes: local, reservedBytes: localReservedBytes(env) };
}

let reader: () => ComputersHost | null = () => computersHost([]);

/** The server sets this once, so the host follows its config and the bots' own VPS servers. */
export function setComputersHostReader(read: () => ComputersHost | null): void {
  reader = read;
}

export function readComputersHost(): ComputersHost | null {
  return reader();
}
