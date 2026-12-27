import { describe, expect, it } from "vitest";

import { conceptWords, textConcepts, wordConcepts } from "./concepts.ts";

describe("concepts", () => {
  it("meets Spanish and English words for one subject", () => {
    expect([...textConcepts("que me paguen lo que me deben")].sort()).toEqual(["collect", "pay"]);
    expect(textConcepts("unpaid invoices")).toContain("collect");
    expect(textConcepts("campaña")).toContain("advert");
  });

  it("does not take a word for another that starts alike", () => {
    expect(wordConcepts("página")).toEqual(["website"]);
    expect(wordConcepts("debug")).toEqual([]);
    expect(wordConcepts("deberías")).toEqual([]);
    expect(wordConcepts("carta")).toEqual([]);
    expect(wordConcepts("casarse")).toEqual([]);
    expect(wordConcepts("costumbre")).toEqual([]);
  });

  it("says nothing for greetings and for verbs that fit any task", () => {
    expect([...textConcepts("hola, hazme esto por favor; make it, send it, look at it")]).toEqual([]);
  });

  it("lists words an index can ask for, without accents", () => {
    for (const { text } of conceptWords("collect")) expect(text).toMatch(/^[a-z]+$/);
  });
});
