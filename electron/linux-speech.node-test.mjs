import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createSpeechInstall, findRecorder, helperLaunch, speechAssets } from "./linux-speech.mjs";

const HELPER = fileURLToPath(new URL("./resources/speech-helper-linux.mjs", import.meta.url));
const folder = t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "unelora-linux-speech-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const pinned = (name, text, extra) => ({ name, url: `https://x.test/${name}`, bytes: text.length, sha256: createHash("sha256").update(text).digest("hex"), ...extra });
const serving = bodies => async url => new Response(bodies[path.basename(url)]);

test("every published engine is pinned by size and SHA-256 over https; other processors have none", () => {
  for (const arch of ["x64", "arm64"]) {
    for (const asset of speechAssets(arch)) {
      assert.match(asset.url, /^https:\/\//);
      assert.match(asset.sha256, /^[0-9a-f]{64}$/);
      assert.ok(asset.bytes > 0);
    }
  }
  assert.equal(speechAssets("ia32"), null);
  assert.equal(createSpeechInstall({ directory: "/x", assets: null }).supported, false);
});

test("a download is ready only once every file matched, and two asks share one download", async t => {
  const directory = folder(t);
  const assets = [pinned("engine", "code", { unpack: true }), pinned("words", "abc")];
  let calls = 0;
  const serve = serving({ engine: "code", words: "abc" });
  const install = createSpeechInstall({ directory, assets, fetchImpl: url => { calls += 1; return serve(url); }, unpack: async (file, into) => fs.copyFileSync(file, path.join(into, "index.js")) });
  assert.equal(install.ready(), false);
  await Promise.all([install.start(), install.start()]);
  assert.equal(calls, 2);
  assert.equal(install.ready(), true);
  assert.equal(fs.readFileSync(path.join(install.home, "node_modules", "engine", "index.js"), "utf8"), "code");
  assert.deepEqual(fs.readdirSync(directory), [path.basename(install.home)]);
});

test("a changed or oversized file is never installed, and a later try can succeed", async t => {
  const directory = folder(t);
  const bodies = { words: "abd" };
  const logged = [];
  const install = createSpeechInstall({ directory, assets: [pinned("words", "abc")], fetchImpl: url => serving(bodies)(url), log: line => logged.push(line) });
  await install.start();
  bodies.words = "abcdef";
  await install.start();
  assert.equal(install.ready(), false);
  assert.deepEqual(fs.readdirSync(directory), []);
  assert.equal(logged.length, 2);
  bodies.words = "abc";
  await install.start();
  assert.equal(install.ready(), true);
});

test("records with PulseAudio or PipeWire first, then ALSA, from absolute folders only", () => {
  const has = (...files) => file => files.includes(file);
  const env = { PATH: ".:/usr/local/bin:/usr/bin" };
  assert.equal(findRecorder(env, has("/usr/bin/parec", "/usr/bin/arecord"))[0], "/usr/bin/parec");
  assert.equal(findRecorder(env, has("/usr/bin/arecord", "parec"))[0], "/usr/bin/arecord");
  assert.equal(findRecorder(env, () => false), null);
});

/** Runs the real helper with a recorder that plays `pcm` and an engine that reports how much it was given. */
const hear = async (t, pcm, { endpointMs = 0, stays = false, during = () => {} } = {}) => {
  const home = folder(t);
  const engine = path.join(home, "node_modules", "sherpa-onnx-node");
  fs.mkdirSync(engine, { recursive: true });
  fs.writeFileSync(path.join(engine, "index.js"), `exports.OfflineRecognizer = class {
    createStream() { return { acceptWaveform({ samples }) { this.heard = samples.length; } }; }
    decode() {}
    getResult(stream) { return { text: " " + (stream.heard / 16000).toFixed(1) + "s " }; }
  };`);
  fs.writeFileSync(path.join(home, "pcm"), pcm);
  const player = `process.stdout.write(require("fs").readFileSync(${JSON.stringify(path.join(home, "pcm"))}));${stays ? "setInterval(()=>{},1000)" : ""}`;
  const { file, args, env } = helperLaunch({ helper: HELPER, home, recorder: [process.execPath, "-e", player], endpointMs, arch: "x64" });
  const child = spawn(file, args, { env, stdio: ["pipe", "pipe", "inherit"] });
  t.after(() => child.kill());
  let out = "";
  child.stdout.on("data", chunk => { out += chunk; during(child, out); });
  const code = await new Promise(resolve => child.on("close", resolve));
  return { code, lines: out.trim().split("\n").filter(Boolean).map(line => JSON.parse(line)) };
};
const tone = seconds => Buffer.from(Int16Array.from({ length: seconds * 16_000 }, (_, i) => Math.sin(i / 5) * 8_000).buffer);
const quiet = seconds => Buffer.alloc(seconds * 32_000);

test("a pause ends the turn, and only the speech is transcribed", async t => {
  const { code, lines } = await hear(t, Buffer.concat([quiet(3), tone(2), quiet(3)]), { endpointMs: 900, stays: true });
  assert.equal(code, 0);
  assert.deepEqual(lines[0], { partial: true, text: "…" });
  const heard = Number.parseFloat(lines.at(-1).text);
  assert.equal(lines.at(-1).partial, false);
  assert.ok(heard > 2 && heard < 3.2, `${heard}`);
});

test("silence ends with empty words, never with a guess", async t => {
  assert.deepEqual(await hear(t, quiet(2)), { code: 0, lines: [{ partial: false, text: "" }] });
});

test("a long dictation is heard in windows Whisper can take", async t => {
  const { lines } = await hear(t, tone(70));
  const parts = lines.at(-1).text.split(" ").map(Number.parseFloat);
  assert.ok(parts.length >= 3 && parts.every(part => part <= 28.1), parts.join());
  assert.ok(Math.abs(parts.reduce((a, b) => a + b, 0) - 70) < 0.3);
});

test("finish sends what was heard; the app going away ends without a word", async t => {
  const finished = await hear(t, tone(1), { stays: true, during: child => child.stdin.write("finish\n") });
  assert.equal(finished.lines.at(-1).partial, false);
  const gone = await hear(t, tone(1), { stays: true, during: child => child.stdin.end() });
  assert.deepEqual(gone, { code: 0, lines: [{ partial: true, text: "…" }] });
});

test("a microphone that cannot be opened is reported", async t => {
  const home = folder(t);
  const { file, args, env } = helperLaunch({ helper: HELPER, home, recorder: [path.join(home, "missing")], endpointMs: 0, arch: "x64" });
  const child = spawn(file, args, { env, stdio: ["pipe", "pipe", "inherit"] });
  let out = "";
  child.stdout.on("data", chunk => { out += chunk; });
  assert.equal(await new Promise(resolve => child.on("close", resolve)), 1);
  assert.deepEqual(JSON.parse(out), { error: "mic-failed" });
});
