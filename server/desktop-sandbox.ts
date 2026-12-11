// What lets a bot's own desktop keep Chrome's sandbox and open ready to work (server/container-computer.ts builds and
// starts the desktop).
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import desktopSeccomp from "../connector/profiles/seccomp-omb-home.json" with { type: "json" };
import { DATA_DIR } from "./config.ts";

type Runtime = "docker" | "podman" | "container";

/** The seccomp profile the server's own sandbox uses (deploy/box): Docker's default refuses the user namespaces Chrome's
 * own sandbox makes. Written where only this account reads it; the runtime reads it once, when it creates the desktop. */
export async function desktopSeccompProfile(platform: NodeJS.Platform, runtime: Runtime): Promise<string | undefined> {
  if (platform !== "linux" || runtime === "container") return undefined;
  const file = join(DATA_DIR, "desktop-seccomp.json");
  try {
    await mkdir(DATA_DIR, { recursive: true, mode: 0o700 });
    await writeFile(file, JSON.stringify(desktopSeccomp), { mode: 0o600 });
    return file;
  } catch (error) {
    console.warn(`Local VM: could not write the desktop's seccomp profile, so Chrome runs without its own sandbox there: ${error instanceof Error ? error.message : error}`);
    return undefined;
  }
}

/** Dockerfile lines that open the desktop with a Terminal in the bot's workspace. */
export function desktopTerminalDockerfile(workspace: string): string {
  return `# The desktop opens with a Terminal in the bot's workspace, once: a person who closes it is not given another.
RUN if command -v xfce4-terminal >/dev/null 2>&1; then \\
      printf '%s\\n' \\
        '#!/bin/sh' \\
        'attempt=0' \\
        'until DISPLAY=:1 xset q >/dev/null 2>&1; do' \\
        '  attempt=$((attempt + 1))' \\
        '  if [ "$attempt" -ge 45 ]; then exit 0; fi' \\
        '  sleep 1' \\
        'done' \\
        'exec xfce4-terminal --working-directory=${workspace}' \\
        > /usr/local/bin/start-unelora-terminal.sh \\
      && chmod 0755 /usr/local/bin/start-unelora-terminal.sh \\
      && printf '%s\\n' \\
        '' \\
        '[program:unelora-terminal]' \\
        'command=/usr/local/bin/start-unelora-terminal.sh' \\
        'user=cua' \\
        'environment=HOME="/home/cua",USER="cua",DISPLAY=":1"' \\
        'autorestart=false' \\
        'startsecs=0' \\
        'priority=40' \\
        >> /etc/supervisor/supervisord.conf; \\
    fi`;
}

/** Dockerfile lines for the script that starts the desktop's Cua Driver. */
export function driverStartDockerfile(executable: string, socket: string): string {
  return `# A bot's own desktop: a 200 ms (not 800) watch for windows an action opens still sees Firefox popups; no cursor glide; plain logs; Chrome keeps its own sandbox whenever this container can make the user, PID and network namespaces it needs (on Linux the desktop gets a seccomp profile that allows them); only where it cannot, Chrome would exit with code 21, so there its sandbox is off and the container stays the isolation boundary. --grant existing-profile lets the bot attach the browser tools to Chromium it opened on this desktop; without it every attach is refused with browser_consent_required.
RUN printf '%s\\n' \\
      '#!/bin/sh' \\
      '/usr/local/bin/prepare-unelora-workspace.sh' \\
      'attempt=0' \\
      'until DISPLAY=:1 xset q >/dev/null 2>&1; do' \\
      '  attempt=$((attempt + 1))' \\
      '  if [ "$attempt" -ge 45 ]; then echo "X display :1 did not become ready within 45 seconds" >&2; exit 1; fi' \\
      '  sleep 1' \\
      'done' \\
      'if unshare --user --pid --net --fork true 2>/dev/null; then sandbox=""; else sandbox="CUA_DRIVER_BROWSER_NO_SANDBOX=1"; echo "Chrome runs without its own sandbox: this desktop cannot make user namespaces" >&2; fi' \\
      'exec env $sandbox CUA_DRIVER_INSTALL_CHANNEL=python_package CUA_DRIVER_RS_TELEMETRY_ENABLED=0 CUA_DRIVER_WINDOW_CHANGE_TIMEOUT_MS=200 NO_COLOR=1 ${executable} serve --socket ${socket} --permission-mode standard --grant existing-profile --cursor-reduced-motion on' \\
      > /usr/local/bin/start-unelora-cua-driver.sh \\
    && chmod 0755 /usr/local/bin/start-unelora-cua-driver.sh`;
}
