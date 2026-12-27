import { describe, expect, it } from "vitest";
import { RememberedPermission } from "./remembered-permission.ts";

const phone = { authorization: "Bearer phone" };
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("remembered permission", () => {
  it("keeps a session speaking while Unelora does not answer", async () => {
    let answer: Promise<boolean | null> = Promise.resolve(true);
    const permission = new RememberedPermission(() => answer);
    expect(await permission.allows(phone)).toBe(true);
    answer = new Promise(() => {});
    expect(await permission.allows(phone)).toBe(true);
    expect(await permission.allows(phone)).toBe(true);
  });

  it("never lets in a session that was not allowed", async () => {
    const asked: string[] = [];
    const permission = new RememberedPermission(async (headers) => { asked.push(headers.authorization!); return headers === phone ? true : null; });
    expect(await permission.allows(phone)).toBe(true);
    expect(await permission.allows({ authorization: "Bearer stranger" })).toBe(false);
    expect(await permission.allows({ authorization: "Bearer stranger" })).toBe(false);
    expect(asked).toHaveLength(3);
  });

  it("ends at the next sentence once Unelora refuses", async () => {
    let allowed = true;
    const permission = new RememberedPermission(async () => allowed);
    expect(await permission.allows(phone)).toBe(true);
    allowed = false;
    await permission.allows(phone);
    await settle();
    expect(await permission.allows(phone)).toBe(false);
  });

  it("forgets ten minutes after the last yes", async () => {
    let now = 0;
    let allowed: boolean | null = true;
    const permission = new RememberedPermission(async () => allowed, () => now);
    expect(await permission.allows(phone)).toBe(true);
    await settle();
    allowed = null;
    now = 9 * 60_000;
    expect(await permission.allows(phone)).toBe(true);
    await settle();
    now = 10 * 60_000;
    expect(await permission.allows(phone)).toBe(false);
  });
});
