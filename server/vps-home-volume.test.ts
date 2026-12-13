import { describe, expect, it } from "vitest";

import { VPS_CONTAINER_LABEL, VPS_ENVIRONMENT_LABEL, VPS_MANAGED_LABEL, vpsContainerName } from "./vps-computer.ts";
import {
  ensureVpsHomeVolume,
  removeVpsHomeVolume,
  vpsHomeMountArgs,
  vpsHomeVolumeIsSafe,
  vpsHomeVolumeName,
  vpsMountsAreSafe,
} from "./vps-home-volume.ts";

const NAME = vpsContainerName("bot-1");
const VOLUME = `${NAME}-home`;
const ENVIRONMENT = "11111111-2222-4333-8444-555555555555";
const OURS = { [VPS_MANAGED_LABEL]: "1", [VPS_CONTAINER_LABEL]: NAME, [VPS_ENVIRONMENT_LABEL]: ENVIRONMENT };
const HOME_MOUNT = { Type: "volume", Name: VOLUME, Source: `/var/lib/docker/volumes/${VOLUME}/_data`, Destination: "/home/cua/workspace", Driver: "local", RW: true };

type Volume = { Driver?: string; Options?: Record<string, string> | null; Labels?: Record<string, string> };

function docker(initial: Volume | null, failRemove?: string) {
  let volume = initial;
  const calls: string[][] = [];
  const run = async (args: string[]) => {
    calls.push(args);
    if (args[1] === "inspect") {
      if (!volume) throw new Error(`Error response from daemon: get ${args[2]}: no such volume`);
      return { stdout: JSON.stringify([{ Name: args[2], ...volume }]) };
    }
    if (args[1] === "create") {
      volume = { Driver: "local", Options: null, Labels: {} };
      return { stdout: `${args.at(-1)}\n` };
    }
    if (args[1] === "rm") {
      if (failRemove) throw new Error(failRemove);
      volume = null;
      return { stdout: `${args.at(-1)}\n` };
    }
    throw new Error(`unexpected command: ${args.join(" ")}`);
  };
  return { calls, run, current: () => volume };
}

describe("VPS home volume", () => {
  it("names one volume per desktop and mounts it where the Local VM keeps its durable folder", () => {
    expect(vpsHomeVolumeName(NAME)).toBe(VOLUME);
    expect(vpsHomeVolumeName(vpsContainerName("bot-2"))).not.toBe(VOLUME);
    expect(vpsHomeMountArgs(NAME)).toEqual(["--mount", `type=volume,source=${VOLUME},target=/home/cua/workspace`]);
    expect(() => vpsHomeVolumeName("../etc")).toThrow(/invalid/);
    expect(() => vpsHomeVolumeName("someone-else")).toThrow(/invalid/);
  });

  it("creates the volume once with this install's labels and reuses it after", async () => {
    const fresh = docker(null);
    await expect(ensureVpsHomeVolume(fresh.run, NAME, ENVIRONMENT)).resolves.toBe("created");
    expect(fresh.calls.at(-1)).toEqual([
      "volume", "create", "--driver", "local",
      "--label", `${VPS_MANAGED_LABEL}=1`,
      "--label", `${VPS_CONTAINER_LABEL}=${NAME}`,
      "--label", `${VPS_ENVIRONMENT_LABEL}=${ENVIRONMENT}`,
      VOLUME,
    ]);

    const kept = docker({ Driver: "local", Options: {}, Labels: OURS });
    await expect(ensureVpsHomeVolume(kept.run, NAME, ENVIRONMENT)).resolves.toBe("reused");
    expect(kept.calls.map((args) => args[1])).toEqual(["inspect"]);
  });

  it("never mounts a volume that reaches a host path or belongs to someone else", async () => {
    expect(vpsHomeVolumeIsSafe({ Driver: "local", Options: null, Labels: OURS }, NAME, ENVIRONMENT)).toBe(true);
    expect(vpsHomeVolumeIsSafe({ Driver: "local", Options: { type: "none", device: "/", o: "bind" }, Labels: OURS }, NAME, ENVIRONMENT)).toBe(false);
    expect(vpsHomeVolumeIsSafe({ Driver: "nfs", Options: null, Labels: OURS }, NAME, ENVIRONMENT)).toBe(false);
    expect(vpsHomeVolumeIsSafe({ Driver: "local", Options: null, Labels: { ...OURS, [VPS_CONTAINER_LABEL]: "other" } }, NAME, ENVIRONMENT)).toBe(false);
    expect(vpsHomeVolumeIsSafe({ Driver: "local", Options: null, Labels: { ...OURS, [VPS_ENVIRONMENT_LABEL]: "another-install" } }, NAME, ENVIRONMENT)).toBe(false);
    expect(vpsHomeVolumeIsSafe({ Driver: "local", Options: null }, NAME, ENVIRONMENT)).toBe(false);

    const foreign = docker({ Driver: "local", Options: null, Labels: {} });
    await expect(ensureVpsHomeVolume(foreign.run, NAME, ENVIRONMENT)).rejects.toMatchObject({ status: 409, message: expect.stringContaining(VOLUME) });
    expect(foreign.calls.map((args) => args[1])).toEqual(["inspect"]);
  });

  it("removes only its own volume, and reports a removal the VPS refused", async () => {
    const ours = docker({ Driver: "local", Labels: OURS });
    await expect(removeVpsHomeVolume(ours.run, NAME)).resolves.toBe("removed");
    expect(ours.calls.at(-1)).toEqual(["volume", "rm", VOLUME]);
    expect(ours.current()).toBeNull();

    await expect(removeVpsHomeVolume(docker(null).run, NAME)).resolves.toBe("absent");

    const foreign = docker({ Driver: "local", Labels: { [VPS_MANAGED_LABEL]: "1", [VPS_CONTAINER_LABEL]: "other" } });
    await expect(removeVpsHomeVolume(foreign.run, NAME)).resolves.toBe("kept");
    expect(foreign.calls.some((args) => args[1] === "rm")).toBe(false);

    const refused = docker({ Driver: "local", Labels: OURS }, "volume is in use");
    await expect(removeVpsHomeVolume(refused.run, NAME)).rejects.toMatchObject({
      status: 502,
      message: expect.stringContaining("volume is in use"),
    });
  });

  it("accepts no mounts or exactly the desktop's own volume, and nothing else", () => {
    expect(vpsMountsAreSafe({ Mounts: [] }, NAME)).toBe(true);
    expect(vpsMountsAreSafe({ Mounts: [HOME_MOUNT] }, NAME)).toBe(true);
    expect(vpsMountsAreSafe({}, NAME)).toBe(false);
    expect(vpsMountsAreSafe({ Mounts: [HOME_MOUNT, HOME_MOUNT] }, NAME)).toBe(false);
    expect(vpsMountsAreSafe({ Mounts: [{ ...HOME_MOUNT, Type: "bind", Source: "/" }] }, NAME)).toBe(false);
    expect(vpsMountsAreSafe({ Mounts: [{ ...HOME_MOUNT, Name: `${vpsContainerName("bot-2")}-home` }] }, NAME)).toBe(false);
    expect(vpsMountsAreSafe({ Mounts: [{ ...HOME_MOUNT, Destination: "/" }] }, NAME)).toBe(false);
    expect(vpsMountsAreSafe({ Mounts: [{ ...HOME_MOUNT, Driver: "nfs" }] }, NAME)).toBe(false);
    expect(vpsMountsAreSafe({ Mounts: [{ ...HOME_MOUNT, RW: false }] }, NAME)).toBe(false);
    expect(vpsMountsAreSafe({ Mounts: [HOME_MOUNT], HostConfig: { Binds: ["/:/host"] } }, NAME)).toBe(false);
    expect(vpsMountsAreSafe({ Mounts: [], HostConfig: { VolumesFrom: ["other"] } }, NAME)).toBe(false);
  });
});
