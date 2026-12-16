// Pressing Esc twice to stop everything follows Freefall's kill switch,
// Copyright (c) 2026 Freefall contributors, MIT License (third_party/freefall/LICENSE).
import { spawn } from "node:child_process";
import readline from "node:readline";

const TWICE_MS = 1_000;
const LISTEN_MS = 10 * 60_000;

/** Listens for the person's own Esc twice within a second, from the first time a bot acts on this screen until ten
 * minutes after the last one. The helper only hears the key: the app in front still gets it. `binary()` is null where
 * there is no helper. */
export function createStopKey({ binary, onStop, now = Date.now, start = spawn, log = () => {} }) {
  let child = null, idle = null, last = -Infinity, closed = false;
  const end = () => {
    clearTimeout(idle);
    const ending = child;
    child = null; last = -Infinity;
    ending?.kill();
  };
  const pressed = () => {
    const at = now();
    if (at - last > TWICE_MS) { last = at; return; }
    last = -Infinity;
    onStop();
  };
  const listen = () => {
    let path;
    try { path = binary(); } catch (error) { return log(`stop key: ${error?.message ?? error}`); }
    if (!path) return;
    const started = start(path, ["--stop-key"], { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    child = started;
    const gone = () => { if (child === started) child = null; };
    started.on("error", (error) => { log(`stop key: ${error.message}`); gone(); });
    started.on("exit", (code) => { if (child === started && code) log(`stop key: the helper ended with ${code}`); gone(); });
    started.stdin.on("error", () => {});
    readline.createInterface({ input: started.stdout }).on("line", (line) => { if (child === started && line === "esc") pressed(); });
  };
  return {
    /** A bot is acting on this screen now. */
    acting() {
      if (closed) return;
      if (!child) listen();
      clearTimeout(idle);
      idle = setTimeout(end, LISTEN_MS);
      idle.unref?.();
    },
    close() { closed = true; end(); },
  };
}
