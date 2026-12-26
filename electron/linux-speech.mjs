import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { accessSync, constants, createWriteStream, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";

const DOWNLOAD_TIMEOUT_MS = 15 * 60_000;
const NPM = "https://registry.npmjs.org";
const MODEL = "https://huggingface.co/csukuangfj/sherpa-onnx-whisper-base/resolve/bb53ee204431c90d314c1cc08d28d23e5b7927cc";
const NATIVE = {
  x64: { name: "sherpa-onnx-linux-x64", bytes: 11_957_555, sha256: "12ea991d3532b9f0780071e52d706ff744b3badacd54600652ea667e9a98c7ab" },
  arm64: { name: "sherpa-onnx-linux-arm64", bytes: 14_753_238, sha256: "ac29f524c3746ad7f3ec97c5a6ee90fdae5b4bcf74c08aae558f8f89f3d26a19" },
};

const npmPackage = ({ name, ...pin }) => ({ ...pin, name, unpack: true, url: `${NPM}/${name}/-/${name}-2.0.4.tgz` });

/** What this computer downloads once to turn speech into text by itself; null where no engine is published. */
export function speechAssets(arch = process.arch) {
  const native = NATIVE[arch];
  if (!native) return null;
  return [
    npmPackage(native),
    npmPackage({ name: "sherpa-onnx-node", bytes: 15_399, sha256: "0e843137db4beaf61519041dbb3e319055e1c5e6f89f89f47fe69f8f3a806c8a" }),
    { name: "base-tokens.txt", bytes: 816_730, sha256: "b34b360dbb493e781e479794586d661700670d65564001f23024971d1f2fa126", url: `${MODEL}/base-tokens.txt` },
    { name: "base-encoder.int8.onnx", bytes: 29_120_534, sha256: "0b8fb1304b6109976038efff5ace81720e00386f3ff6b54ee8c75291ca0a1e11", url: `${MODEL}/base-encoder.int8.onnx` },
    { name: "base-decoder.int8.onnx", bytes: 130_672_026, sha256: "9759d217388a01b3a4c7c15533201067b48ae819c4daafc8624e64b9409dc02d", url: `${MODEL}/base-decoder.int8.onnx` },
  ];
}

/** Nothing with a wrong size or SHA-256 is ever left at `file`. */
async function download(asset, file, fetchImpl) {
  const response = await fetchImpl(asset.url, { redirect: "follow", signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!response.ok || !response.body) throw new Error(`${asset.name}: HTTP ${response.status}`);
  const digest = createHash("sha256");
  let received = 0;
  const check = new Transform({
    transform(chunk, _encoding, done) {
      received += chunk.length;
      digest.update(chunk);
      done(received > asset.bytes ? new Error(`${asset.name}: larger than its pinned size`) : null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(response.body), check, createWriteStream(file, { mode: 0o600 }));
    if (received !== asset.bytes || digest.digest("hex") !== asset.sha256) throw new Error(`${asset.name}: failed its SHA-256 check`);
  } catch (error) {
    rmSync(file, { force: true });
    throw error;
  }
}

const untar = (archive, into) => promisify(execFile)("tar", ["-xzf", archive, "-C", into, "--strip-components=1"], { windowsHide: true });

/** The folder is complete once `ready` exists, which is written last. */
export function createSpeechInstall({ directory, assets = speechAssets(), fetchImpl = fetch, unpack = untar, log = () => {} }) {
  const version = assets && createHash("sha256").update(assets.map(({ sha256 }) => sha256).join()).digest("hex").slice(0, 12);
  const home = version && path.join(directory, version);
  let running = null;

  async function install() {
    const staging = `${home}.${randomBytes(4).toString("hex")}.part`;
    try {
      mkdirSync(staging, { recursive: true, mode: 0o700 });
      for (const asset of assets) {
        const file = path.join(staging, asset.unpack ? `${asset.name}.tgz` : asset.name);
        await download(asset, file, fetchImpl);
        if (!asset.unpack) continue;
        const into = path.join(staging, "node_modules", asset.name);
        mkdirSync(into, { recursive: true });
        await unpack(file, into);
        rmSync(file);
      }
      writeFileSync(path.join(staging, "ready"), "");
      rmSync(home, { recursive: true, force: true });
      renameSync(staging, home);
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
  }

  return {
    supported: Boolean(assets),
    home,
    ready: () => Boolean(home) && existsSync(path.join(home, "ready")),
    /** One download at a time; a failed one can be tried again. */
    start() {
      running ??= install()
        .catch((error) => log(`speech download failed: ${error?.message ?? error}`))
        .finally(() => { running = null; });
      return running;
    },
  };
}

const RECORDERS = [
  ["parec", "--raw", "--format=s16le", "--rate=16000", "--channels=1", "--latency-msec=30"],
  ["arecord", "-q", "-t", "raw", "-f", "S16_LE", "-r", "16000", "-c", "1"],
];

const executable = (file) => {
  try { accessSync(file, constants.X_OK); return true; } catch { return false; }
};

/** The first recorder on this computer (PulseAudio or PipeWire, then ALSA) with its arguments, or null. */
export function findRecorder(env = process.env, runs = executable) {
  const folders = (env.PATH ?? "").split(":").filter((folder) => folder.startsWith("/"));
  for (const [name, ...args] of RECORDERS) {
    const folder = folders.find((candidate) => runs(path.posix.join(candidate, name)));
    if (folder) return [path.posix.join(folder, name), ...args];
  }
  return null;
}

export function helperLaunch({ helper, home, recorder, endpointMs, arch = process.arch, env = process.env, node = process.execPath }) {
  const libraries = path.join(home, "node_modules", NATIVE[arch].name);
  return {
    file: node,
    args: [helper, "--engine", home, "--model", home, "--recorder", JSON.stringify(recorder), "--endpoint-ms", String(endpointMs)],
    env: { ...env, ELECTRON_RUN_AS_NODE: "1", LD_LIBRARY_PATH: [libraries, env.LD_LIBRARY_PATH].filter(Boolean).join(":") },
  };
}
