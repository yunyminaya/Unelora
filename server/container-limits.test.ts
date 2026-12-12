import { describe, expect, it } from "vitest";

import { agentComputersThatFit, desktopMemoryGb, localReservedBytes, VOICE_SERVER_RESERVE_BYTES } from "./container-limits.ts";
import { smallMachineNote } from "./chief-of-staff.ts";
import { computersHost } from "./desktop-capacity.ts";
import { localVmResources } from "./local-vm-settings.ts";

const GB = 1024 ** 3;
const KOKORO = { OMB_VOICE_SERVER: "http://voice:8880" };

describe("a desktop's memory fitted to the machine", () => {
  it("gives 2 GB on a 4 GB server, 1 GB only where 2 cannot fit, and the default on a large one", () => {
    expect(desktopMemoryGb(undefined, 3.8 * GB)).toBe(2);
    expect(desktopMemoryGb(undefined, 8 * GB)).toBe(2);
    expect(desktopMemoryGb(undefined, 2 * GB)).toBe(1);
    expect(desktopMemoryGb(undefined, 32 * GB)).toBe(4);
    expect(desktopMemoryGb(undefined, null)).toBe(4);
    expect(desktopMemoryGb(undefined, 0)).toBe(4);
    expect(desktopMemoryGb(undefined, Number.NaN)).toBe(4);
  });

  it("counts the voice server's memory as taken on the machine it shares", () => {
    expect(localReservedBytes(KOKORO)).toBe(VOICE_SERVER_RESERVE_BYTES);
    expect(localReservedBytes({ OMB_VOICE_SERVER: " " })).toBe(0);
    expect(localReservedBytes({})).toBe(0);
    expect(localVmResources({} as never, 4 * GB, 0)).toEqual({ memoryGb: 2, cpus: 2 });
    expect(localVmResources({} as never, 4 * GB, localReservedBytes(KOKORO))).toEqual({ memoryGb: 1, cpus: 2 });
    expect(localVmResources({} as never, 16 * GB, localReservedBytes(KOKORO)).memoryGb).toBe(4);
  });

  it("keeps the size the person chose", () => {
    expect(desktopMemoryGb(6, 4 * GB)).toBe(6);
    expect(desktopMemoryGb(6, 4 * GB, VOICE_SERVER_RESERVE_BYTES)).toBe(6);
    expect(localVmResources({ localVm: { memoryGb: 3 } } as never, 4 * GB, VOICE_SERVER_RESERVE_BYTES).memoryGb).toBe(3);
  });
});

describe("how many bots a small machine fits", () => {
  it("counts bots with their own computer, at least one", () => {
    expect(agentComputersThatFit(4 * GB)).toEqual({ hostGb: 4, bots: 1 });
    expect(agentComputersThatFit(8 * GB)).toEqual({ hostGb: 8, bots: 3 });
    expect(agentComputersThatFit(16 * GB)).toBeNull();
    expect(agentComputersThatFit(null)).toBeNull();
  });

  it("leaves the voice server its memory: a 4 GB server with it still fits one bot, a 10 GB one is small again", () => {
    expect(agentComputersThatFit(4 * GB, VOICE_SERVER_RESERVE_BYTES)).toEqual({ hostGb: 4, bots: 1 });
    expect(agentComputersThatFit(10 * GB)).toBeNull();
    expect(agentComputersThatFit(10 * GB, VOICE_SERVER_RESERVE_BYTES)).toEqual({ hostGb: 10, bots: 3 });
  });

  it("has the Chief recommend that many, or one bot doing all the work", () => {
    expect(smallMachineNote({ bytes: 4 * GB, reservedBytes: 0 })).toContain("has 4 GB of memory: one bot can use its own computer at once");
    expect(smallMachineNote({ bytes: 4 * GB, reservedBytes: 0 })).toContain("recommend one bot doing all the work");
    expect(smallMachineNote({ bytes: 4 * GB, reservedBytes: VOICE_SERVER_RESERVE_BYTES })).toContain("4 GB of memory, part of it kept for the voice server: one bot");
    expect(smallMachineNote({ bytes: 8 * GB, reservedBytes: 0 })).toContain("recommend 3 bots that split the work");
    expect(smallMachineNote({ bytes: 16 * GB, reservedBytes: 0 })).toBe("");
    expect(smallMachineNote(null)).toBe("");
  });
});

describe("where the bots' computers run", () => {
  it("is this machine less the voice server, without a VPS", () => {
    expect(computersHost([], 4 * GB, KOKORO, new Map())).toEqual({ bytes: 4 * GB, reservedBytes: VOICE_SERVER_RESERVE_BYTES });
    expect(computersHost([], 4 * GB, {}, new Map())).toEqual({ bytes: 4 * GB, reservedBytes: 0 });
  });

  it("is the smallest measured VPS with one in play, and unknown until one is measured", () => {
    expect(computersHost(["big", "small"], 64 * GB, KOKORO, new Map([["big", 32 * GB], ["small", 4 * GB]]))).toEqual({ bytes: 4 * GB, reservedBytes: 0 });
    expect(computersHost(["new"], 4 * GB, {}, new Map())).toBeNull();
  });
});
