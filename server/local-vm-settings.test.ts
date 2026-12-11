import { describe, expect, it } from "vitest";

import { localVmConfigSchema, localVmPreservesInstalledApps } from "./local-vm-settings.ts";

describe("Local VM settings", () => {
  it("keeps installed apps unless a person turned it off", () => {
    expect(localVmPreservesInstalledApps({})).toBe(true);
    expect(localVmPreservesInstalledApps({ localVm: { mode: "per-bot", maxInstances: 4 } })).toBe(true);
    expect(localVmPreservesInstalledApps({ localVm: { preserveInstalledApps: true } })).toBe(true);
    expect(localVmPreservesInstalledApps({ localVm: { preserveInstalledApps: false } })).toBe(false);
  });

  it("still accepts and keeps an explicit choice in the saved config", () => {
    expect(localVmConfigSchema.parse({ preserveInstalledApps: false })).toEqual({ preserveInstalledApps: false });
    expect(localVmConfigSchema.parse({})).toEqual({});
  });
});
