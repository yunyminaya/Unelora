import { describe, expect, it } from "vitest";

import { saysModelMissing } from "./missing-models.ts";

describe("saysModelMissing", () => {
  it("reads the providers' ways of saying a model is gone", () => {
    expect(saysModelMissing(404, JSON.stringify({ error: { message: "The requested model was not found. It may not exist, or this API key may not have access to it." } }))).toBe(true);
    expect(saysModelMissing(404, JSON.stringify({ error: { code: "model_not_found", message: "The model `gpt-x` does not exist" } }))).toBe(true);
    expect(saysModelMissing(404, "Unknown model: muse-old")).toBe(true);
  });

  it("is not a wrong address, nor a model error under another status", () => {
    expect(saysModelMissing(404, "<html><body>Not Found</body></html>")).toBe(false);
    expect(saysModelMissing(404, "")).toBe(false);
    expect(saysModelMissing(400, "model_not_found")).toBe(false);
  });
});
