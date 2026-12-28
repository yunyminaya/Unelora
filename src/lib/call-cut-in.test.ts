import { describe, expect, it } from "vitest";
import { cutInWords, onlyAsksForQuiet, wordsFrom } from "./call-cut-in";

const SAID = "Hoy tienes tres citas. La primera es a las nueve con el contador.";

describe("cutting in on a call", () => {
  it("does not take the bot's own voice for the person", () => {
    for (const heard of ["", "hoy tienes tres", "Hoy tienes tres citas la primera", "hoy tienes tres sitas la primera es", "la primera es a las 9 con el contador"]) {
      expect(cutInWords(heard, SAID).text, heard).toBe("");
    }
  });

  it("hears the person over the voice and keeps only their words", () => {
    expect(cutInWords("hoy tienes tres citas cancela todas por favor", SAID).text).toBe("cancela todas por favor");
    expect(cutInWords("mejor llama a mi hermano", SAID).text).toBe("mejor llama a mi hermano");
  });

  it("stops at one word that asks for quiet", () => {
    expect(cutInWords("hoy tienes tres espera", SAID).text).toBe("espera");
    expect(cutInWords("¡Cállate!", SAID).text).toBe("¡Cállate!");
    expect(onlyAsksForQuiet("espera, para")).toBe(true);
    expect(onlyAsksForQuiet("espera, llama a Ana")).toBe(false);
    expect(onlyAsksForQuiet("")).toBe(false);
  });

  it("keeps the start of a sentence whose next words the bot had said too", () => {
    const { from } = cutInWords("hoy tienes tres citas mueve esa", SAID);
    expect(wordsFrom("hoy tienes tres citas mueve esa a las nueve", from)).toBe("mueve esa a las nueve");
  });
});
