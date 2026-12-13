/** Firefox alone runs about 430 threads with seven tabs open (Debian 12, Oct 2026): under a 512 cap its next tab, and
 * every `docker exec` into the desktop, fail to fork. The cap still stops a fork bomb. */
export const PIDS_LIMIT = 4096;
/** The cap desktops were made with before. Any other value is someone's choice and stays. */
const PREVIOUS_PIDS_LIMIT = 512;

export interface DesktopResources {
  memoryGb: number;
  cpus: number;
}

export const DEFAULT_DESKTOP_RESOURCES: DesktopResources = { memoryGb: 4, cpus: 2 };
export const MIN_DESKTOP_MEMORY_GB = 2;
export const MAX_DESKTOP_MEMORY_GB = 128;
export const MIN_DESKTOP_CPUS = 1;
export const MAX_DESKTOP_CPUS = 64;

const GIB = 1024 ** 3;

/** What the local speech server (OMB_VOICE_SERVER, Kokoro in deploy/docker-compose.yml) takes from the machine. */
export const VOICE_SERVER_RESERVE_BYTES = 2 * GIB;

/** Memory on this machine already spoken for besides the desktops: the speech server beside it, when one is set. */
export function localReservedBytes(env: NodeJS.ProcessEnv = process.env): number {
  return env.OMB_VOICE_SERVER?.trim() ? VOICE_SERVER_RESERVE_BYTES : 0;
}

/** Whole GiB a machine has left for desktops: its total less what is reserved; null when the total is unknown. */
function spareGb(hostMemoryBytes: number | null | undefined, reservedBytes: number): number | null {
  if (!hostMemoryBytes || !Number.isFinite(hostMemoryBytes) || hostMemoryBytes <= 0) return null;
  return Math.max(0, Math.round((hostMemoryBytes - Math.max(0, reservedBytes)) / GIB));
}

/** A desktop's memory when the person set none, fitted to what the machine it runs on has left (its total less
 * `reservedBytes`): 1 GiB with 3 GiB or less, 2 GiB up to 8 GiB (a 4 GB server keeps room for the server and a second
 * desktop), the default above that. A cap is a ceiling, not a reservation: idle desktops cost what they use. A size the
 * person chose always wins. */
export function desktopMemoryGb(chosen: number | undefined, hostMemoryBytes: number | null | undefined, reservedBytes = 0): number {
  if (chosen !== undefined) return chosen;
  const spare = spareGb(hostMemoryBytes, reservedBytes);
  if (spare === null) return DEFAULT_DESKTOP_RESOURCES.memoryGb;
  if (spare <= 3) return 1;
  if (spare <= 8) return 2;
  return DEFAULT_DESKTOP_RESOURCES.memoryGb;
}

/** On a machine with 8 GiB or less left for desktops (its total less `reservedBytes`), how many bots can each use their own
 * computer at once, with about 2 GiB left for the server: at least one, which then does all the work. Each takes 2 GiB, or
 * 1 GiB where `desktopMemoryGb` gives that. Null on a larger machine (no advice needed) or an unknown one. */
export function agentComputersThatFit(hostMemoryBytes: number | null | undefined, reservedBytes = 0): { hostGb: number; bots: number } | null {
  const spare = spareGb(hostMemoryBytes, reservedBytes);
  if (spare === null || spare > 8) return null;
  const each = desktopMemoryGb(undefined, hostMemoryBytes, reservedBytes);
  return { hostGb: Math.round(hostMemoryBytes! / GIB), bots: Math.max(1, Math.floor((spare - 2) / each)) };
}

/** Memory and swap share one limit, so a desktop gets no swap: past its budget the kernel kills processes in it rather than
 * letting it thrash the host. */
export function resourceArgs(resources: DesktopResources, options: { swap: boolean }): string[] {
  const memory = `${resources.memoryGb}g`;
  return ["--memory", memory, ...(options.swap ? ["--memory-swap", memory] : []), "--cpus", String(resources.cpus)];
}

const raised = new Set<string>();

/** Docker and Podman change an existing container's cap in place, running or stopped, so a desktop made under the old cap
 * needs no recreate. Tried once per container per run: an engine without `update --pids-limit` keeps the old cap. */
export function raisePidsLimit(
  container: string,
  current: number | null | undefined,
  docker: (args: string[], timeoutMs?: number) => Promise<unknown>,
): void {
  if (current !== PREVIOUS_PIDS_LIMIT || raised.has(container)) return;
  raised.add(container);
  void Promise.resolve().then(() => docker(["update", "--pids-limit", String(PIDS_LIMIT), container], 15_000)).catch(() => {});
}

/** A stopped desktop takes the configured limits before it starts. An engine without `update --memory` keeps the old ones. */
export async function applyResourcesBeforeStart(
  container: string,
  resources: DesktopResources,
  docker: (args: string[], timeoutMs?: number) => Promise<unknown>,
): Promise<void> {
  await docker(["update", ...resourceArgs(resources, { swap: true }), container], 15_000).catch(() => {});
}
