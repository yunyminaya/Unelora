import { describe, expect, it } from "vitest";

import { agentComputersThatFit, desktopMemoryGb } from "./container-limits.ts";
import { smallMachineNote } from "./chief-of-staff.ts";
import { localVmResources } from "./local-vm-settings.ts";

const GB = 1024 ** 3;

describe("a desktop's memory fitted to the machine", () => {
  it("gives 2 GB on a 4 GB server, 1 GB only where 2 cannot fit, and the default on a large one", () => {
    expect(desktopMemoryGb(undefined, 3.8 * GB)).toBe(2);
    expect(desktopMemoryGb(undefined, 8 * GB)).toBe(2);
    expect(desktopMemoryGb(undefined, 2 * GB)).toBe(1);
    expect(desktopMemoryGb(undefined, 32 * GB)).toBe(4);
    expect(desktopMemoryGb(undefined, null)).toBe(4);
  });

  it("keeps the size the person chose", () => {
    expect(desktopMemoryGb(6, 4 * GB)).toBe(6);
    expect(localVmResources({ localVm: { memoryGb: 3 } } as never, 4 * GB).memoryGb).toBe(3);
    expect(localVmResources({} as never, 4 * GB)).toEqual({ memoryGb: 2, cpus: 2 });
  });
});

describe("how many bots a small machine fits", () => {
  it("counts bots with their own 2 GB computer, at least one", () => {
    expect(agentComputersThatFit(4 * GB)).toEqual({ hostGb: 4, bots: 1 });
    expect(agentComputersThatFit(8 * GB)).toEqual({ hostGb: 8, bots: 3 });
    expect(agentComputersThatFit(16 * GB)).toBeNull();
  });

  it("has the Chief recommend that many, or one bot doing all the work", () => {
    expect(smallMachineNote(4 * GB)).toContain("This machine has 4 GB of memory: one bot can use its own computer at once");
    expect(smallMachineNote(4 * GB)).toContain("recommend one bot doing all the work");
    expect(smallMachineNote(8 * GB)).toContain("recommend 3 bots that split the work");
    expect(smallMachineNote(16 * GB)).toBe("");
  });
});
