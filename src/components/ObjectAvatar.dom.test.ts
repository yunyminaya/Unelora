// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";

import { VELA_STATES, type VelaState } from "@/lib/mascot";
import { objectLook } from "./ObjectAvatar";

describe("objectLook", () => {
  it.each<[VelaState, ReturnType<typeof objectLook>]>([
    ["idle", { state: "idle", mood: "neutral" }],
    ["thinking", { state: "thinking", mood: "neutral" }],
    ["writing", { state: "working", mood: "neutral" }],
    ["searching", { state: "working", mood: "neutral" }],
    ["alerting", { state: "waiting", mood: "neutral" }],
    ["sad", { state: "blocked", mood: "neutral" }],
    ["celebrate", { state: "done", mood: "neutral" }],
    ["laughing", { state: "idle", mood: "happy" }],
    ["sleeping", { state: "idle", mood: "neutral" }],
  ])("shows %s as %o", (state, expected) => {
    expect(objectLook(state)).toEqual(expected);
  });

  it("gives every mascot state a look", () => {
    for (const state of VELA_STATES) expect(objectLook(state).state).toBeTypeOf("string");
  });
});
