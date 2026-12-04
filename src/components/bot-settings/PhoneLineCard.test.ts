import { describe, expect, it } from "vitest";
import { allowedNumbers, phoneLinesView } from "./PhoneLineCard";

describe("phone line card", () => {
  it("draws only an answer that carries the lines, and hides the card for anything else", () => {
    expect(phoneLinesView({ connected: false, account: null, lines: [] })).toEqual({ connected: false, account: null, lines: [] });
    expect(phoneLinesView({})).toBeNull();
    expect(phoneLinesView(null)).toBeNull();
    expect(phoneLinesView({ connected: true, lines: "x" })).toBeNull();
  });

  it("reads who may reach the line", () => {
    expect(allowedNumbers("  ")).toBe("anyone");
    expect(allowedNumbers("+15551234567\n+15557654321")).toEqual(["+15551234567", "+15557654321"]);
  });
});
