// Stage the pinned Obscura build (no rendering, no stealth) each desktop package carries as the bots' quick page reader.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { browserExtractionCommand, releaseBytes } from "./prepare-browser.mjs";
import { executableTarget } from "./prepare-cloudflared.mjs";

export const READER_VERSION = "0.2.9";
const release = (asset, bytes, sha256, files) => Object.freeze({
  asset, bytes, sha256, files: Object.freeze(files),
  url: `https://github.com/h4ckf0r0day/obscura/releases/download/v${READER_VERSION}/${asset}`,
});
export const READER_ASSETS = Object.freeze({
  "darwin-arm64": release("obscura-aarch64-macos-no-render.tar.gz", 39946987, "b3de912fbe7a890cf1e148d19f3e97133a6fe2f2df7f54e9619d9a92f482777f", {
    obscura: "f38b86b84c97e679f20ef814eeb26198bfbd6451fe7a7fcadf4c3049395b012f",
  }),
  "darwin-x64": release("obscura-x86_64-macos-no-render.tar.gz", 42056177, "5bd8b067e2fabd0989496b91c543f74a1ec00e44499e29018553b0152a69ec11", {
    obscura: "71c33661e5b5293e4136121a0fe7095394180ca82ec11d140137ffb7bb2e05b2",
  }),
  "linux-x64": release("obscura-x86_64-linux-no-render.tar.gz", 44124028, "49e252e1d030f367fd1c8cbf62a456b70cbacf4be5e848cb96f39eaec3b5aad5", {
    obscura: "087b39ed52a60854f56e2ed5879298413eddba478834173c6045f82289f45378",
  }),
  "win32-x64": release("obscura-x86_64-windows-no-render.zip", 44189097, "34fe04b5fea0687a456cfb31b392a6880e1e8931c64dcd688156df14bdcd99bb", {
    "obscura.exe": "88cc48dd8a9f40fa9061a14ac9d5d67561cb4f57285d455057e6eadbb9b56aa0",
    "vcruntime140.dll": "eb1ee979bf02324712346e5bdbfc59c785388bc50d18cc2688aae4b0734915a0",
    "vcruntime140_1.dll": "a14b4a42a2c6df04d6d53a8340816023d953406f7f3d94996c7cab30c414ff63",
  }),
});

const spec = (target) => {
  if (!Object.hasOwn(READER_ASSETS, target)) throw new Error(`The page reader has no pinned build for ${target}`);
  return READER_ASSETS[target];
};

export function readerTargets(args = [], platform = process.platform, arch = process.arch) {
  if (args.length > 1 || (args.length === 1 && args[0] !== "--current")) throw new Error("Usage: node scripts/prepare-reader.mjs [--current]");
  const targets = platform === "darwin" && args.length === 0 ? ["darwin-arm64", "darwin-x64"] : [`${platform}-${arch}`];
  targets.forEach(spec);
  return targets;
}

/** The directory holds exactly the pinned files. macOS signing rewrites the executable, so this runs before it. */
export function verifyReader(directory, target) {
  const { files } = spec(target);
  const found = readdirSync(directory).sort();
  if (JSON.stringify(found) !== JSON.stringify(Object.keys(files).sort())) throw new Error(`Unexpected entries in the page reader: ${found.join(", ")}`);
  for (const [name, sha256] of Object.entries(files)) {
    const file = join(directory, name);
    if (!lstatSync(file).isFile()) throw new Error(`The page reader's ${name} is not a regular file`);
    const bytes = readFileSync(file);
    if (createHash("sha256").update(bytes).digest("hex") !== sha256) throw new Error(`The page reader's ${name} failed SHA-256 verification`);
    if (name.startsWith("obscura") && executableTarget(bytes) !== target) throw new Error(`The page reader is not built for ${target}`);
  }
}

export async function stageReader(root, target, { cacheDirectory = process.env.OMB_BROWSER_ARCHIVE_DIR ?? join(root, "dist-native", "browser-archives") } = {}) {
  const pinned = spec(target);
  const parent = join(root, "dist-native", "web-reader");
  mkdirSync(parent, { recursive: true });
  const scratch = mkdtempSync(join(parent, `.prepare-${target}-`));
  try {
    const archive = join(scratch, pinned.asset);
    const extracted = join(scratch, "extracted");
    const stage = join(scratch, "stage");
    mkdirSync(extracted);
    mkdirSync(stage);
    writeFileSync(archive, await releaseBytes(pinned, cacheDirectory));
    const command = pinned.asset.endsWith(".zip") ? browserExtractionCommand(archive, extracted) : { file: "tar", args: ["-xzf", archive, "-C", extracted] };
    const result = spawnSync(command.file, command.args, { encoding: "utf8", windowsHide: true, timeout: 120_000 });
    if (result.error || result.status !== 0) throw new Error(`Page reader extraction failed: ${result.error?.message ?? result.stderr}`);
    for (const name of Object.keys(pinned.files)) {
      copyFileSync(join(extracted, name), join(stage, name));
      if (process.platform !== "win32") chmodSync(join(stage, name), 0o755);
    }
    verifyReader(stage, target);
    const destination = join(parent, target);
    if (existsSync(destination)) rmSync(destination, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    renameSync(stage, destination);
    console.log(`Page reader ready: Obscura ${READER_VERSION} (${target})`);
    return destination;
  } finally {
    rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  for (const target of readerTargets(process.argv.slice(2))) await stageReader(fileURLToPath(new URL("../", import.meta.url)), target);
}
