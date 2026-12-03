import { expect, it } from "vitest";

import { probeSite } from "./site-probe.ts";

it("tells an answer from a failure, and never asks an address that is not public", async () => {
  const answer = (status: number) => ({ isPublic: async () => true, fetch: (async () => new Response(null, { status })) as typeof fetch });
  expect(await probeSite("https://a.example", answer(200))).toBe(true);
  expect(await probeSite("https://a.example", answer(404))).toBe(true);
  expect(await probeSite("https://a.example", answer(503))).toBe(false);
  expect(await probeSite("https://a.example", { isPublic: async () => true, fetch: async () => { throw new Error("refused"); } })).toBe(false);
  let asked = 0;
  for (const url of ["https://127.0.0.1", "https://192.168.1.4", "https://printer.local", "http://1.1.1.1"]) {
    expect(await probeSite(url, { fetch: async () => { asked += 1; return new Response(); } }), url).toBeNull();
  }
  expect(asked).toBe(0);
});
