import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, it } from "vitest";

import { probeBwrap } from "../../bot-box/detect.ts";
import { readerBoxArgs } from "./reader.ts";

const BWRAP = "/usr/bin/bwrap";
const binary = process.env.OMB_OBSCURA_PATH ?? "";
const boxed = process.platform === "linux" && existsSync(BWRAP) && probeBwrap(BWRAP);
const inBox = (program: string, args: string[]) => {
  const box = readerBoxArgs(program);
  return execFileSync(BWRAP, [...box, ...args], { encoding: "utf8", env: { PATH: "/usr/bin:/bin", HOME: "/tmp" }, timeout: 20_000 });
};

it.skipIf(!boxed)("starts a program that sees neither the home folder nor other processes", () => {
  expect(inBox("/usr/bin/env", ["ls", "-A", "/"]).split("\n").filter(Boolean).filter((name) => ["home", "root", "data", "proc", "etc"].includes(name))).toEqual(["etc"]);
  expect(inBox("/usr/bin/env", ["ls", "-A", "/etc"])).not.toContain("passwd");
});

it.skipIf(!boxed || !existsSync(binary))("starts Obscura in the box", () => {
  expect(inBox(binary, ["--version"])).toMatch(/obscura/i);
});
