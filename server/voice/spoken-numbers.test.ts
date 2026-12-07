import { describe, expect, it } from "vitest";
import { spokenNumbers } from "./spoken-numbers.ts";

describe("spokenNumbers", () => {
  it("says Spanish numbers, times, money and percentages as words", () => {
    expect(spokenNumbers("Llevas 6.200 pasos y 3,5 km.", "es")).toBe("Llevas seis mil doscientos pasos y tres coma cinco km.");
    expect(spokenNumbers("A las 10:30 y 7:05.", "es")).toBe("A las diez y treinta y siete y cinco.");
    expect(spokenNumbers("Oxígeno 97 %, cuesta $1,250.50 en 2026, 21 mil, 100.", "es"))
      .toBe("Oxígeno noventa y siete por ciento, cuesta mil doscientos cincuenta coma cinco dólares en dos mil veintiséis, veintiuno mil, cien.");
  });

  it("says English numbers as words", () => {
    expect(spokenNumbers("You walked 6,200 steps, 3.5 miles at 7:05.", "en")).toBe("You walked six thousand two hundred steps, three point five miles at seven oh five.");
  });
});
