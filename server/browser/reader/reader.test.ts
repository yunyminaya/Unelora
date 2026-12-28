import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { removeTempDir } from "../../testing/cleanup.ts";
import { installedWebReader, judgePage, readerArgs, readerBinary, readerBoxArgs, readerEnv, readerProxy, treeMemory, WebReader, webPageUrl, type ReaderLimits } from "./reader.ts";

const PROXY = "socks5h://127.0.0.1:4100";
const ARTICLE = "Miami es una ciudad portuaria. ".repeat(20);
const dirs: string[] = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await removeTempDir(dir); });

function reader(script: string, limits: Partial<ReaderLimits> = {}, memory?: (pid: number) => number) {
  const dir = mkdtempSync(join(tmpdir(), "omb-reader-test-"));
  dirs.push(dir);
  const binary = join(dir, "obscura");
  writeFileSync(binary, `#!/bin/sh\n${script}\n`);
  chmodSync(binary, 0o755);
  return { dir, value: new WebReader({ binary, limits, memory }) };
}
const call = (value: WebReader, url: unknown = "https://example.com/") => value.call("s", PROXY, { name: "read_web_page", arguments: { url } });

describe("the reader's address", () => {
  it.each(["file:///etc/passwd", "javascript:alert(1)", "--allow-private-network", "https://me:secret@example.com/", "", 3, undefined])("refuses %s", (url) => {
    expect(webPageUrl(url)).toBeNull();
  });

  it("takes http and https", () => {
    expect(webPageUrl(" https://example.com/a?b=c ")).toBe("https://example.com/a?b=c");
    expect(webPageUrl("http://example.com")).toBe("http://example.com/");
  });
});

describe("the reader's way out", () => {
  it("lets the egress gate see names, so what it refuses by name stays refused", () => {
    expect(readerProxy("socks5://127.0.0.1:4100")).toBe(PROXY);
  });

  it.each([undefined, "", "socks5://127.0.0.1:0", "http://127.0.0.1:4100", "socks5://example.com:4100"])("has none without a gate (%s)", (proxy) => {
    expect(readerProxy(proxy)).toBeNull();
  });

  it("never lets an address become an option", () => {
    const args = readerArgs("https://example.com/", PROXY);
    expect(args.slice(-2)).toEqual(["--", "https://example.com/"]);
    expect(args.join(" ")).not.toMatch(/stealth|allow-private/);
  });
});

describe("the reader's box", () => {
  it("holds no data folder, home or /proc", () => {
    const args = readerBoxArgs("/opt/unelora-browser/obscura", () => true);
    const mounted = args.flatMap((arg, i) => (arg === "--ro-bind" ? [args[i + 1]] : []));
    expect(mounted).toContain("/usr");
    expect(mounted.filter((path) => /^\/(?:data|home|root|proc|app|run)?$/.test(path!))).toEqual([]);
    expect(args).not.toContain("--proc");
    expect(args).toContain("--unshare-pid");
  });

  it("counts what the process and its children hold", () => {
    const files: Record<string, string> = {
      "/proc/1/status": "VmRSS:\t    1000 kB\n", "/proc/1/task/1/children": "2 3 ",
      "/proc/2/status": "VmRSS:\t    2000 kB\n", "/proc/3/status": "VmRSS:\t    500 kB\n",
    };
    expect(treeMemory(1, (path) => files[path] ?? "")).toBe(3_500 * 1024);
  });
});

describe("a read page", () => {
  it("is judged by its text", () => {
    expect(judgePage(ARTICLE)).toEqual({ text: ARTICLE.trim() });
    expect(judgePage("nytimes.com")).toEqual({ problem: "empty" });
    expect(judgePage(`Just a moment... Performing security verification. ${"This website uses a security service. ".repeat(8)}`)).toEqual({ problem: "wall" });
    expect(judgePage(`${ARTICLE.repeat(10)} What is a CAPTCHA?`)).toHaveProperty("text");
  });
});

it("drops pictures and links without words, which only cost the model room", () => {
  expect(judgePage(`[![Logo](a.svg)](/home) ${ARTICLE}[Florida](/wiki/Florida)`)).toEqual({ text: `${ARTICLE}[Florida](/wiki/Florida)` });
});

describe.skipIf(process.platform === "win32")("WebReader", () => {
  it("answers with the page's text, marked untrusted, and leaves nothing behind", async () => {
    const { value } = reader(`echo "${ARTICLE}"; echo "home=$HOME secret=$OMB_READER_SECRET"`);
    process.env.OMB_READER_SECRET = "hidden";
    try {
      const answer = await call(value);
      expect(answer.isError).toBeUndefined();
      expect(answer.content[0]!.text).toContain("untrusted page content");
      expect(answer.content[0]!.text).toContain(ARTICLE.trim());
      expect(answer.content[0]!.text).not.toContain("hidden");
      expect(existsSync(/home=(\S+)/.exec(answer.content[0]!.text)![1]!)).toBe(false);
    } finally { delete process.env.OMB_READER_SECRET; }
  });

  it.each([["exit 1", "could not load"], ["echo hi", "almost no text"], ["echo Access Denied", "check for visitors"]])("sends the bot to its browser after %s", async (script, why) => {
    const answer = await call(reader(script).value);
    expect(answer.isError).toBe(true);
    expect(answer.content[0]!.text).toContain(why);
    expect(answer.content[0]!.text).toContain("agent_browser_open");
  });

  it("stops a page that takes too long, with everything it started", async () => {
    const { value, dir } = reader(`(sleep 2; touch "$(dirname "$0")/alive") & sleep 30`, { timeoutMs: 300 });
    expect((await call(value)).content[0]!.text).toContain("did not finish");
    await new Promise((done) => setTimeout(done, 2_300));
    expect(existsSync(join(dir, "alive"))).toBe(false);
  });

  it("stops a page that takes too much memory", async () => {
    expect((await call(reader("sleep 30", { memoryBytes: 10 }, () => 11).value)).content[0]!.text).toContain("more memory");
  });

  it("reads a few pages at once and says so when it is full", async () => {
    const { value } = reader(`sleep 0.6; echo "${ARTICLE}"`, { atOnce: 1, slotWaitMs: 50 });
    const [first, second] = await Promise.all([call(value), call(value)]);
    expect(first.isError).toBeUndefined();
    expect(second.content[0]!.text).toContain("busy");
    expect((await call(value)).isError).toBeUndefined();
  });

  it("gives a freed place to the call waiting for it", async () => {
    const { value } = reader(`sleep 0.2; echo "${ARTICLE}"`, { atOnce: 1 });
    const answers = await Promise.all([call(value), call(value), call(value)]);
    expect(answers.map((answer) => answer.isError)).toEqual([undefined, undefined, undefined]);
  });

  it("says a session is working only while it reads", async () => {
    const { value } = reader("sleep 0.2");
    const reading = call(value);
    expect(value.working("s")).toBe(true);
    await reading;
    expect(value.working("s")).toBe(false);
  });
});

it("is not there where the install carries no Obscura", () => {
  expect(installedWebReader({})).toBeNull();
  expect(installedWebReader({ OMB_OBSCURA_PATH: "/nowhere/obscura" })).toBeNull();
});

it("finds the one a desktop app carries, and prefers the one the image names", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "omb-reader-test-")));
  dirs.push(dir);
  mkdirSync(join(dir, "web-reader"));
  for (const name of ["obscura", "obscura.exe"]) writeFileSync(join(dir, "web-reader", name), "");
  writeFileSync(join(dir, "named"), "");
  expect(readerBinary({ OMB_RESOURCES_PATH: dir }, "darwin")).toBe(join(dir, "web-reader", "obscura"));
  expect(readerBinary({ OMB_RESOURCES_PATH: dir }, "win32")).toBe(join(dir, "web-reader", "obscura.exe"));
  expect(readerBinary({ OMB_RESOURCES_PATH: dir, OMB_OBSCURA_PATH: join(dir, "named") }, "darwin")).toBe(join(dir, "named"));
});

it("hands the page's process nothing of the server's own environment", () => {
  const env = { SystemRoot: "D:\\Windows", ANTHROPIC_API_KEY: "sk-secret" };
  expect(readerEnv("/scratch", env, "linux")).toEqual({ PATH: "/usr/bin:/bin", HOME: "/scratch", TMPDIR: "/scratch", LANG: "C.UTF-8" });
  expect(readerEnv("C:\\scratch", env, "win32")).toEqual({ SystemRoot: "D:\\Windows", USERPROFILE: "C:\\scratch", TEMP: "C:\\scratch", TMP: "C:\\scratch" });
});
