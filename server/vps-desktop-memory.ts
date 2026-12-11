import type { AppConfig } from "./config.ts";
import { desktopMemoryGb, type DesktopResources } from "./container-limits.ts";
import { vpsResources } from "./vps-config.ts";
import { noteVpsMemory } from "./desktop-capacity.ts";

type Run = (args: string[], timeoutMs?: number) => Promise<{ stdout: string }>;

/** A VPS desktop's memory left unset fits the VPS (`desktopMemoryGb`): Docker reports its total once, when a desktop is made
 * or started; a host that does not answer keeps the default. */
export function fittedVpsResources(cfg: AppConfig, run: Run): () => Promise<DesktopResources> {
  let fitted: Promise<DesktopResources> | null = null;
  return () => (fitted ??= (async () => {
    const set = vpsResources(cfg);
    if (cfg.vps?.memoryGb !== undefined) return set;
    let hostBytes: number | null = null;
    try {
      hostBytes = Number((await run(["info", "--format", "{{.MemTotal}}"], 20_000)).stdout.trim());
    } catch {}
    noteVpsMemory(cfg.vps?.sshAlias, hostBytes);
    return { ...set, memoryGb: desktopMemoryGb(undefined, hostBytes) };
  })());
}
