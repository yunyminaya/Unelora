import { describe, expect, it } from "vitest";
import { csvCell } from "./csv.ts";
import { describeTables, NO_TABLE, tableCsv, type PageTable } from "./page-tables.ts";

const table = (rows: number, caption = "Precios"): PageTable => ({ caption, columns: ["Nombre", "Precio"], rows: Array.from({ length: rows }, (_, i) => [`P${i + 1}`, "1,50"]), total: rows });

describe("csvCell", () => {
  it.each([["a", "a"], ["a,b", '"a,b"'], ['di "sí"', '"di ""sí"""'], ["=1+1", "'=1+1"], ["@x", "'@x"], ["-5%", "-5%"], ["-A1", "'-A1"], ["+1 305", "+1 305"]])("%s → %s", (from, to) => expect(csvCell(from)).toBe(to));
});

describe("describeTables", () => {
  it("answers rows in pages and names the other tables", () => {
    const { text } = describeTables([table(3), table(2, "Otra")], { offset: 1, limit: 1 });
    expect(text).toContain('table 1 "Precios": 3 rows');
    expect(text).toContain('Nombre,Precio\nP2,"1,50"');
    expect(text).toContain("1 more rows: call again with offset 2");
    expect(text).toContain('table 2 "Otra"');
  });

  it("says when there is none, or no such number", () => {
    expect(describeTables([], {}).text).toBe(NO_TABLE);
    expect(describeTables([table(2)], { index: 4 })).toMatchObject({ text: expect.stringContaining("There are 1 tables") });
  });

  it("writes every row to the file", () => expect(tableCsv(table(80)).trim().split("\n")).toHaveLength(81));
});
