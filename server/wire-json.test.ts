import type { ServerResponse } from "node:http";
import { describe, expect, it } from "vitest";

import { json } from "./harness/http.ts";
import { wireJson } from "./wire-json.ts";

const round = (value: unknown) => JSON.parse(wireJson(JSON.stringify(value)));

describe("wireJson", () => {
  it("replaces each half character and nothing else", () => {
    const paw = "🐾";
    expect(round({ a: `x${paw[0]}`, b: `${paw[1]}y`, c: paw[0]! + paw[0]! })).toEqual({ a: "x\ufffd", b: "\ufffdy", c: "\ufffd\ufffd" });
  });

  it("leaves whole characters and written-out escapes as they are", () => {
    const value = { emoji: "🐾 ñ", typed: "\\ud83d", twice: "\\\\ud83d", path: "C:\\udata" };
    expect(wireJson(JSON.stringify(value))).toBe(JSON.stringify(value));
  });

  it("finds a half character right after a backslash", () => {
    expect(round("\\" + "🐾"[0])).toBe("\\\ufffd");
  });

  it("covers every JSON reply", () => {
    let sent = "";
    const res = { writeHead() {}, end(data: string) { sent = data; } } as unknown as ServerResponse;
    json(res, 200, { detail: "🐾".slice(0, 1) });
    expect(sent).toBe('{"detail":"\ufffd"}');
  });
});
