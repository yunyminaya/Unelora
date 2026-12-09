import { describe, expect, it } from "vitest";

import { strongestEffort } from "./turn-effort.ts";

const engine = (levels: string[]) => ({ capabilities: { effortLevels: levels } }) as never;

describe("the effort a stuck turn gets", () => {
  it("is the strongest the model offers, never ultra", () => {
    expect(strongestEffort({ model: "m" }, engine(["low", "medium", "high", "xhigh", "max", "ultra"]))).toBe("max");
    expect(strongestEffort({ model: "m" }, engine(["low", "medium", "high"]))).toBe("high");
    expect(strongestEffort({ model: "m" }, engine(["low", "ultra"]))).toBeUndefined();
    expect(strongestEffort({ model: "m" }, engine([]))).toBeUndefined();
  });

  it("leaves a level or variant the bot chose alone", () => {
    expect(strongestEffort({ model: "m", effort: "low" }, engine(["low", "high"]))).toBeUndefined();
    expect(strongestEffort({ model: "m", variant: "fast" }, engine(["low", "high"]))).toBeUndefined();
  });
});
