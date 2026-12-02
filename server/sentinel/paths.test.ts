import { describe, expect, it } from "vitest";

import { defaultSentinelOut, isInside } from "./paths.ts";

describe("sentinel paths", () => {
  it("keeps Sentinel's files in the platform's state folder, outside the data dir", () => {
    expect(defaultSentinelOut("/Users/vela/.unelora", "darwin", "/Users/vela", {})).toBe("/Users/vela/Library/Application Support/unelora-sentinel");
    expect(defaultSentinelOut("/home/vela/.unelora", "linux", "/home/vela", {})).toBe("/home/vela/.local/state/unelora-sentinel");
    expect(defaultSentinelOut("/home/vela/.unelora", "linux", "/home/vela", { XDG_STATE_HOME: "/var/state/vela" })).toBe("/var/state/vela/unelora-sentinel");
    // a relative XDG_STATE_HOME is invalid by the spec and ignored
    expect(defaultSentinelOut("/home/vela/.unelora", "linux", "/home/vela", { XDG_STATE_HOME: "state" })).toBe("/home/vela/.local/state/unelora-sentinel");
    expect(defaultSentinelOut("C:\\Users\\vela\\.unelora", "win32", "C:\\Users\\vela", { LOCALAPPDATA: "D:\\Local" })).toBe("D:\\Local\\unelora-sentinel");
  });

  it("gives any other data dir its own subfolder, the same one every time", () => {
    const other = defaultSentinelOut("/srv/omb-data", "linux", "/home/vela", {});
    expect(other).toMatch(/^\/home\/vela\/\.local\/state\/unelora-sentinel\/data-[0-9a-f]{12}$/);
    expect(defaultSentinelOut("/srv/omb-data", "linux", "/home/vela", {})).toBe(other);
    expect(defaultSentinelOut("/srv/omb-data-2", "linux", "/home/vela", {})).not.toBe(other);
  });

  it("knows when a folder is inside another", () => {
    expect(isInside("/d/omb/sentinel", "/d/omb", "linux")).toBe(true);
    expect(isInside("/d/omb", "/d/omb", "linux")).toBe(true);
    expect(isInside("/d/omb-sentinel", "/d/omb", "linux")).toBe(false);
    expect(isInside("/d", "/d/omb", "linux")).toBe(false);
    expect(isInside("C:\\d\\omb\\x", "C:\\d\\omb", "win32")).toBe(true);
  });
});
