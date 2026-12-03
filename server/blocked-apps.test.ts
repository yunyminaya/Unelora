import { expect, it } from "vitest";

import { blockedTarget, callTargets } from "./blocked-apps.ts";

const call = (name: string, args: Record<string, unknown>) => ({ method: "tools/call", params: { name, arguments: args } });
const at = (path?: string) => () => path;

it("stops a password app by name, bundle or the process a click aims at, and no other app", () => {
  for (const frame of [call("launch_app", { bundle_id: "com.apple.Passwords" }), call("launch_app", { name: "1password.app" })]) {
    expect(blockedTarget(callTargets(frame, at()))).toBeDefined();
  }
  expect(blockedTarget(callTargets(call("click", { pid: 42, x: 1 }), at("/System/Applications/Passwords.app/Contents/MacOS/Passwords")))).toBe("Passwords");
  for (const frame of [call("launch_app", { name: "Notes" }), call("click", { x: 1 }), call("type_text", { name: "Passwords", text: "x" })]) {
    expect(blockedTarget(callTargets(frame, at("/Applications/Safari.app/Contents/MacOS/Safari")))).toBeUndefined();
  }
});

it("takes the person's own list, an empty one included", () => {
  const bank = callTargets(call("launch_app", { name: "My Bank" }));
  expect(blockedTarget(bank, ["my bank"])).toBe("my bank");
  expect(blockedTarget(callTargets(call("launch_app", { name: "Passwords" })), [])).toBeUndefined();
});

it("reads a real process's path", () => {
  if (process.platform === "win32") return;
  expect(callTargets(call("click", { pid: process.pid }))).toContain("node");
});
