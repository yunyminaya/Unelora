// Each VPS desktop keeps its workspace (files, browser profiles, ~/.local apps) on its own Docker volume, mounted where the
// Local VM binds its durable folder, so a stop, a VPS reboot or a replacement keeps them; only deleting the computer erases it.
import { VM_WORKSPACE_GUEST } from "./container-computer.ts";
import { VPS_CONTAINER_LABEL, VPS_ENVIRONMENT_LABEL, VPS_MANAGED_LABEL } from "./vps-computer.ts";

const VPS_CONTAINER_NAME = /^unelora-vps-[a-z0-9][a-z0-9_.-]*$/;

type DockerRun = (args: string[]) => Promise<{ stdout: string }>;

interface DockerVolume {
  Driver?: string;
  Options?: Record<string, string> | null;
  Labels?: Record<string, string> | null;
}

interface DockerMount {
  Type?: string;
  Name?: string;
  Destination?: string;
  Driver?: string;
  RW?: boolean;
}

export function vpsHomeVolumeName(containerName: string): string {
  if (!VPS_CONTAINER_NAME.test(containerName)) throw new Error("invalid managed VPS container name");
  return `${containerName}-home`;
}

export function vpsHomeMountArgs(containerName: string): string[] {
  return ["--mount", `type=volume,source=${vpsHomeVolumeName(containerName)},target=${VM_WORKSPACE_GUEST}`];
}

function isMissingVolume(error: unknown): boolean {
  return /no such volume/i.test(error instanceof Error ? error.message : String(error));
}

function errorDetail(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replace(/[\r\n\t]+/g, " ").trim().slice(0, 200);
}

async function inspectVolume(run: DockerRun, name: string): Promise<DockerVolume | null> {
  try {
    const parsed = JSON.parse((await run(["volume", "inspect", name])).stdout) as unknown;
    return Array.isArray(parsed) && parsed[0] && typeof parsed[0] === "object" ? parsed[0] as DockerVolume : {};
  } catch (error) {
    if (isMissingVolume(error)) return null;
    throw error;
  }
}

function belongsTo(volume: DockerVolume, containerName: string): boolean {
  return volume.Labels?.[VPS_MANAGED_LABEL] === "1" && volume.Labels?.[VPS_CONTAINER_LABEL] === containerName;
}

/**
 * Security invariant: a volume made with driver options (`-o type=none -o device=/ -o o=bind`) mounts a host path, so only
 * a plain local volume this install labelled for this container is ever mounted.
 */
export function vpsHomeVolumeIsSafe(volume: DockerVolume, containerName: string, environmentId: string): boolean {
  const environment = volume.Labels?.[VPS_ENVIRONMENT_LABEL];
  return (
    volume.Driver === "local" &&
    Object.keys(volume.Options ?? {}).length === 0 &&
    belongsTo(volume, containerName) &&
    (environment === undefined || environment === environmentId)
  );
}

/** Creates the desktop's volume once and reuses it after; refuses a same-named volume Unelora did not make. */
export async function ensureVpsHomeVolume(
  run: DockerRun,
  containerName: string,
  environmentId: string,
): Promise<"created" | "reused"> {
  const name = vpsHomeVolumeName(containerName);
  const existing = await inspectVolume(run, name);
  if (existing) {
    if (vpsHomeVolumeIsSafe(existing, containerName, environmentId)) return "reused";
    throw Object.assign(
      new Error(`A Docker volume named ${name} already exists on the VPS, but Unelora did not create it. Remove or rename it on the VPS, then try again.`),
      { status: 409 },
    );
  }
  await run([
    "volume", "create",
    "--driver", "local",
    "--label", `${VPS_MANAGED_LABEL}=1`,
    "--label", `${VPS_CONTAINER_LABEL}=${containerName}`,
    "--label", `${VPS_ENVIRONMENT_LABEL}=${environmentId}`,
    name,
  ]);
  return "created";
}

/** Run only after the person confirmed deleting the computer and its container is gone: Docker refuses a volume in use. */
export async function removeVpsHomeVolume(run: DockerRun, containerName: string): Promise<"removed" | "absent" | "kept"> {
  const name = vpsHomeVolumeName(containerName);
  try {
    const volume = await inspectVolume(run, name);
    if (!volume) return "absent";
    if (!belongsTo(volume, containerName)) return "kept";
    await run(["volume", "rm", name]);
    return "removed";
  } catch (error) {
    if (isMissingVolume(error)) return "absent";
    const detail = errorDetail(error);
    throw Object.assign(
      new Error(`The VPS removed this computer but kept its files in the Docker volume ${name}${detail ? `: ${detail}` : ""}`),
      { status: 502 },
    );
  }
}

function isHomeVolumeMount(mount: DockerMount, containerName: string): boolean {
  return (
    mount.Type === "volume" &&
    mount.Name === vpsHomeVolumeName(containerName) &&
    mount.Destination === VM_WORKSPACE_GUEST &&
    mount.Driver === "local" &&
    mount.RW !== false
  );
}

/** No host path reaches the desktop: either nothing is mounted (a desktop made before its volume) or only its own volume. */
export function vpsMountsAreSafe(
  detail: { Mounts?: unknown; HostConfig?: { Binds?: string[] | null; VolumesFrom?: string[] | null } },
  containerName: string,
): boolean {
  const mounts = detail.Mounts;
  if (!Array.isArray(mounts)) return false;
  if (detail.HostConfig?.Binds?.length || detail.HostConfig?.VolumesFrom?.length) return false;
  if (!VPS_CONTAINER_NAME.test(containerName)) return mounts.length === 0;
  return mounts.length === 0 || (mounts.length === 1 && isHomeVolumeMount(mounts[0] as DockerMount, containerName));
}
