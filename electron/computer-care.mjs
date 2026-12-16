import { lstat, opendir, readFile, realpath, rm, rmdir, statfs, unlink } from "node:fs/promises";
import { availableParallelism, freemem, homedir, loadavg, totalmem, uptime } from "node:os";
import { join, sep } from "node:path";

const GB = 1e9;
const DAY = 86_400_000;

export function lowDisk(health) {
  return health.freeBytes < 10 * GB || health.freeBytes < health.totalBytes * 0.05;
}

/** How much of the memory can still be handed out, 0 to 1. */
export function memoryFree(platform, text) {
  if (platform === "darwin") {
    const percent = /free percentage: (\d{1,3})%/u.exec(text)?.[1];
    return percent === undefined ? undefined : Number(percent) / 100;
  }
  const kb = (name) => Number(new RegExp(`^${name}:\\s+(\\d+) kB`, "mu").exec(text)?.[1]);
  const part = kb("MemAvailable") / kb("MemTotal");
  return Number.isFinite(part) ? part : undefined;
}

export async function readHealth(platform, run, signal) {
  const disk = await statfs(homedir());
  if (platform === "win32") {
    // Windows keeps no load average: Node answers 0 there.
    return { freeBytes: disk.bavail * disk.bsize, totalBytes: disk.blocks * disk.bsize, memoryFree: freemem() / totalmem(), upSeconds: uptime() };
  }
  const memory = await (platform === "darwin" ? run("/usr/bin/memory_pressure", ["-Q"], signal) : readFile("/proc/meminfo", "utf8")).catch(() => "");
  signal.throwIfAborted();
  const free = memoryFree(platform, memory);
  return {
    freeBytes: disk.bavail * disk.bsize, totalBytes: disk.blocks * disk.bsize, ...(free === undefined ? {} : { memoryFree: free }),
    load: loadavg()[0] / availableParallelism(), upSeconds: uptime(),
  };
}

/** Folders their own tool fills again when needed. `whole`: each entry is one build, useless with parts missing. */
function caches(platform, home) {
  const files = (name, ...path) => ({ name, path: join(home, ...path), idleDays: 30 });
  const both = [files("npm", ".npm", "_cacache"), files("Gradle", ".gradle", "caches", "build-cache-1")];
  if (platform === "linux") {
    return [...both, files("pip", ".cache", "pip"), files("Yarn", ".cache", "yarn"), files("Go", ".cache", "go-build"), files("thumbnails", ".cache", "thumbnails")];
  }
  return [
    ...both, files("pip", "Library", "Caches", "pip"), files("Yarn", "Library", "Caches", "Yarn"), files("Go", "Library", "Caches", "go-build"),
    files("Homebrew", "Library", "Caches", "Homebrew", "downloads"),
    { name: "Xcode", path: join(home, "Library", "Developer", "Xcode", "DerivedData"), idleDays: 14, whole: true },
  ];
}

/** Every file under a folder, links left alone and never followed. */
async function* filesUnder(folder, signal) {
  const entries = await opendir(folder).catch(() => undefined);
  if (!entries) return;
  for await (const entry of entries) {
    signal.throwIfAborted();
    const path = join(folder, entry.name);
    if (entry.isDirectory()) yield* filesUnder(path, signal);
    else if (entry.isFile()) {
      const stat = await lstat(path).catch(() => undefined);
      if (stat) yield { path, bytes: stat.blocks * 512, changed: Math.max(stat.mtimeMs, stat.ctimeMs) };
    }
  }
}

async function measured(folder, signal) {
  const total = { path: folder, bytes: 0, changed: (await lstat(folder)).mtimeMs };
  for await (const file of filesUnder(folder, signal)) {
    total.bytes += file.bytes;
    total.changed = Math.max(total.changed, file.changed);
  }
  return total;
}

export async function findCleanups(platform, signal, now = Date.now(), home = homedir()) {
  const found = [];
  const realHome = await realpath(home);
  for (const cache of caches(platform, realHome)) {
    // A cache moved elsewhere by a link is the person's own arrangement.
    if ((await realpath(cache.path).catch(() => "")) !== cache.path) continue;
    const idleBefore = now - cache.idleDays * DAY;
    const items = [];
    if (cache.whole) {
      for await (const entry of await opendir(cache.path)) {
        if (!entry.isDirectory()) continue;
        const build = await measured(join(cache.path, entry.name), signal);
        if (build.changed < idleBefore) items.push(build);
      }
    } else {
      for await (const file of filesUnder(cache.path, signal)) if (file.changed < idleBefore) items.push(file);
    }
    const bytes = items.reduce((sum, item) => sum + item.bytes, 0);
    if (bytes >= 1e6) found.push({ name: cache.name, bytes, idleBefore, whole: cache.whole ?? false, items });
  }
  return found.sort((a, b) => b.bytes - a.bytes);
}

/** Removes what was found and is still idle; returns the bytes that went. */
export async function clean(cleanups, signal) {
  let gone = 0;
  for (const cleanup of cleanups) {
    const folders = new Set ();
    for (const item of cleanup.items) {
      signal.throwIfAborted();
      try {
        if ((await realpath(item.path)) !== item.path) continue;
        if (cleanup.whole) {
          if ((await measured(item.path, signal)).changed >= cleanup.idleBefore) continue;
          await rm(item.path, { recursive: true });
        } else {
          const stat = await lstat(item.path);
          if (!stat.isFile() || Math.max(stat.mtimeMs, stat.ctimeMs) >= cleanup.idleBefore) continue;
          await unlink(item.path);
          folders.add(item.path.slice(0, item.path.lastIndexOf(sep)));
        }
        gone += item.bytes;
      } catch (error) {
        signal.throwIfAborted();
        if (!(error instanceof Error && "code" in error)) throw error;
      }
    }
    for (const folder of folders) await rmdir(folder).catch(() => {});
  }
  return gone;
}
