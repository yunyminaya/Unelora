import { describe, expect, it } from "vitest";

import {
  checkSentinelInstall, launchdPlist, sentinelCommand, sentinelLaunchdPlist, sentinelServicePlan, sentinelSystemdService, sentinelSystemdTimer,
  sentinelUnitCommand, serviceCommand, servicePlan, shippedSentinelCli, systemdUnit, unstableInstallWarning, type ServiceSpec,
} from "./service-unit.ts";

const spec: ServiceSpec = {
  node: "/usr/bin/node",
  script: "/usr/lib/node_modules/unelora/cli.js",
  serveArgs: ["--port", "8799", "--data-dir", "/home/vela/.unelora", "--domain", "unelora.example.com", "--no-pair"],
  dataDir: "/home/vela/.unelora",
  user: "vela",
  home: "/home/vela",
  bindsLowPorts: true,
  label: "agentada",
};

describe("service units", () => {
  it("runs the same serve command, with strip-types only for a checkout", () => {
    expect(serviceCommand(spec)).toEqual(["/usr/bin/node", "/usr/lib/node_modules/unelora/cli.js", "serve", ...spec.serveArgs]);
    expect(serviceCommand({ ...spec, script: "/srv/Unelora/server/unelora.ts" })[1]).toBe("--experimental-strip-types");
  });

  it("renders a systemd unit that restarts, runs as the user, and grants low ports only for --domain", () => {
    const unit = systemdUnit(spec);
    expect(unit).toContain("Description=Unelora (agentada)");
    expect(unit).toContain("User=vela");
    expect(unit).toContain("Environment=OMB_DATA_DIR=/home/vela/.unelora");
    expect(unit).toContain("ExecStart=/usr/bin/node /usr/lib/node_modules/unelora/cli.js serve --port 8799 --data-dir /home/vela/.unelora --domain unelora.example.com --no-pair");
    expect(unit).toContain("Restart=always");
    expect(unit).toContain("AmbientCapabilities=CAP_NET_BIND_SERVICE");
    expect(unit).toContain("WantedBy=multi-user.target");
    const local = systemdUnit({ ...spec, bindsLowPorts: false, serveArgs: ["--port", "8799", "--data-dir", "/home/vela/.unelora"] });
    expect(local).not.toContain("CAP_NET_BIND_SERVICE");
    expect(systemdUnit({ ...spec, dataDir: "/home/vela/My Data", serveArgs: ["--data-dir", "/home/vela/My Data"] })).toContain('ExecStart=/usr/bin/node /usr/lib/node_modules/unelora/cli.js serve --data-dir "/home/vela/My Data"');
  });

  it("renders a launchd agent that keeps the server alive and logs under the data dir", () => {
    const plist = launchdPlist({ ...spec, home: "/Users/vela", dataDir: "/Users/vela/.unelora" });
    expect(plist).toContain("<string>com.unelora.serve</string>");
    expect(plist).toContain("<string>/usr/bin/node</string>");
    expect(plist).toContain("<string>serve</string>");
    expect(plist).toContain("<string>unelora.example.com</string>");
    expect(plist).toContain("<key>KeepAlive</key>");
    expect(plist).toContain("/Users/vela/.unelora/logs/service.log");
    // ~/.local/bin is where the Claude Code native installer puts `claude` (and where `codex` and `tailscale` wrappers live)
    expect(plist).toContain("<string>/Users/vela/.local/bin:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin</string>");
    expect(launchdPlist({ ...spec, serveArgs: ["--label", "a & b <c>"] })).toContain("<string>a &amp; b &lt;c&gt;</string>");
  });

  it("refuses to point a service at an npx cache, and knows where each platform's file goes", () => {
    expect(unstableInstallWarning("/home/vela/.npm/_npx/abc123/node_modules/unelora/cli.js")).toMatch(/npm install -g unelora/);
    expect(unstableInstallWarning("/usr/lib/node_modules/unelora/cli.js")).toBeNull();
    const linux = servicePlan("linux", "/home/vela/.unelora");
    expect(linux?.installed).toBe("/etc/systemd/system/unelora.service");
    expect(linux?.activate.join("\n")).toContain("systemctl enable --now unelora");
    const mac = servicePlan("darwin", "/Users/vela/.unelora", "/Users/vela");
    expect(mac?.installed).toBe("/Users/vela/Library/LaunchAgents/com.unelora.serve.plist");
    expect(mac?.activate.join("\n")).toContain("launchctl bootstrap gui/$(id -u)");
    expect(servicePlan("win32", "C:\\x")).toBeNull();
  });

  it("renders Sentinel as a launchd agent on an interval, under its own label, logging outside the data dir", () => {
    const out = "/Users/vela/Library/Application Support/unelora-sentinel";
    const sentinel = { node: "/usr/bin/node", script: "/usr/lib/node_modules/unelora/cli.js", dataDir: "/Users/vela/.unelora", home: "/Users/vela", out };
    expect(sentinelCommand(sentinel)).toEqual(["/usr/bin/node", "/usr/lib/node_modules/unelora/cli.js", "sentinel", "--once", "--data-dir", "/Users/vela/.unelora", "--out", out]);
    expect(sentinelCommand({ ...sentinel, script: "/srv/Unelora/server/unelora.ts" })[1]).toBe("--experimental-strip-types");
    const plist = sentinelLaunchdPlist(sentinel);
    expect(plist).toContain("<string>com.unelora.sentinel</string>");
    expect(plist).toContain("<key>StartInterval</key>\n\t<integer>120</integer>");
    expect(plist).toContain("<string>sentinel</string>");
    expect(plist).not.toContain("KeepAlive");
    expect(plist).toContain(`<string>${out}/sentinel.log</string>`);
    expect(plist).not.toContain(".unelora/logs");
    const mac = sentinelServicePlan("darwin", out, "/Users/vela");
    expect(mac?.files).toEqual([{ name: "com.unelora.sentinel.plist", installed: "/Users/vela/Library/LaunchAgents/com.unelora.sentinel.plist" }]);
    // a path with a space is one argument in the printed commands
    expect(mac?.activate[0]).toBe("mkdir -p /Users/vela/Library/LaunchAgents && cp '/Users/vela/Library/Application Support/unelora-sentinel/com.unelora.sentinel.plist' /Users/vela/Library/LaunchAgents/com.unelora.sentinel.plist");
    expect(mac?.deactivate[0]).toBe("launchctl bootout gui/$(id -u)/com.unelora.sentinel");
  });

  it("renders Sentinel as a systemd user timer, with no root", () => {
    const sentinel = { node: "/usr/bin/node", script: "/usr/lib/node_modules/unelora/cli.js", dataDir: "/home/vela/My Data", home: "/home/vela", out: "/home/vela/.local/state/unelora-sentinel" };
    const unit = sentinelSystemdService(sentinel);
    expect(unit).toContain("Type=oneshot");
    expect(unit).toContain('ExecStart=/usr/bin/node /usr/lib/node_modules/unelora/cli.js sentinel --once --data-dir "/home/vela/My Data" --out /home/vela/.local/state/unelora-sentinel');
    expect(unit).not.toContain("User=");
    expect(sentinelSystemdTimer()).toContain("OnUnitActiveSec=120s");
    expect(sentinelSystemdTimer()).toContain("WantedBy=timers.target");
    const linux = sentinelServicePlan("linux", sentinel.out, "/home/vela");
    expect(linux?.files.map((file) => file.installed)).toEqual(["/home/vela/.config/systemd/user/unelora-sentinel.service", "/home/vela/.config/systemd/user/unelora-sentinel.timer"]);
    expect(linux?.activate[0]).toContain("cp /home/vela/.local/state/unelora-sentinel/unelora-sentinel.service");
    expect(linux?.activate.join("\n")).toContain("systemctl --user enable --now unelora-sentinel.timer");
    expect(linux?.activate.join("\n")).not.toContain("sudo");
    expect(sentinelServicePlan("win32", "C:\\x")).toBeNull();
  });

  it("finds the CLI the installed desktop app ships, and runs it as Node", () => {
    const app = "/Applications/Unelora.app/Contents";
    const present = new Set([`${app}/MacOS/Unelora`, `${app}/Resources/server/unelora.js`]);
    expect(shippedSentinelCli("darwin", "/Users/vela", (path) => present.has(path))).toEqual({ node: `${app}/MacOS/Unelora`, script: `${app}/Resources/server/unelora.js` });
    const user = "/Users/vela/Applications/Unelora.app/Contents";
    expect(shippedSentinelCli("darwin", "/Users/vela", (path) => path.startsWith(user))?.script).toBe(`${user}/Resources/server/unelora.js`);
    expect(shippedSentinelCli("linux", "/home/vela", (path) => path.startsWith("/opt/Unelora/"))).toEqual({ node: "/opt/Unelora/unelora", script: "/opt/Unelora/resources/server/unelora.js" });
    // an app with its script missing, or one released before Sentinel, is no CLI for it
    expect(shippedSentinelCli("darwin", "/Users/vela", (path) => path.endsWith("MacOS/Unelora"))).toBeNull();
    expect(shippedSentinelCli("darwin", "/Users/vela", (path) => present.has(path), () => false)).toBeNull();
    expect(shippedSentinelCli("win32", "C:\\Users\\vela", () => true)).toBeNull();

    const spec = { node: `${app}/MacOS/Unelora`, script: `${app}/Resources/server/unelora.js`, dataDir: "/Users/vela/.unelora", home: "/Users/vela", out: "/tmp/s", electronRunAsNode: true };
    expect(sentinelLaunchdPlist(spec)).toContain("<key>ELECTRON_RUN_AS_NODE</key>\n\t\t<string>1</string>");
    expect(sentinelSystemdService(spec)).toContain("Environment=ELECTRON_RUN_AS_NODE=1");
    expect(sentinelLaunchdPlist({ ...spec, electronRunAsNode: false })).not.toContain("ELECTRON_RUN_AS_NODE");
  });

  it("keeps every path one quoted value in the systemd unit, and refuses one no unit can hold", () => {
    const spec = { node: "/usr/bin/node", script: "/srv/omb/cli.js", dataDir: "/home/vela/100% $HOME\\", home: "/home/my vela", out: "/home/my vela/.local/state/unelora-sentinel" };
    const unit = sentinelSystemdService(spec);
    expect(unit).toContain('Environment="HOME=/home/my vela"');
    // % is no specifier, $ no variable, and the trailing backslash no continuation
    expect(unit).toContain('"/home/vela/100%% $$HOME\\\\"');
    expect(sentinelUnitCommand(unit)).toEqual({ node: "/usr/bin/node", script: "/srv/omb/cli.js" });
    expect(sentinelUnitCommand(sentinelSystemdService({ ...spec, script: "/srv/100% $x/cli.js" }))?.script).toBe("/srv/100% $x/cli.js");
    for (const bad of ["/home/vela\n[Service]\nExecStartPre=/bin/true", "/home/vela\r", "/home/\0vela"]) {
      expect(() => sentinelSystemdService({ ...spec, home: bad })).toThrow(/line break or NUL/);
      expect(() => sentinelLaunchdPlist({ ...spec, dataDir: bad })).toThrow(/line break or NUL/);
    }
  });

  it("reads back what an installed unit runs, and calls it stale when either path is gone", () => {
    const spec = { node: "/opt/node & co/bin/node", script: "/srv/omb/cli.js", dataDir: "/home/vela/My Data", home: "/home/vela", out: "/home/vela/.local/state/unelora-sentinel" };
    expect(sentinelUnitCommand(sentinelLaunchdPlist(spec))).toEqual({ node: "/opt/node & co/bin/node", script: "/srv/omb/cli.js" });
    expect(sentinelUnitCommand(sentinelSystemdService(spec))).toEqual({ node: "/opt/node & co/bin/node", script: "/srv/omb/cli.js" });
    expect(sentinelUnitCommand("[Service]\nType=oneshot\n")).toBeNull();

    const unit = "/home/vela/.config/systemd/user/unelora-sentinel.service";
    const timer = "/home/vela/.config/systemd/user/unelora-sentinel.timer";
    const files = new Map([[unit, sentinelSystemdService(spec)]]);
    const fs = (present: string[]) => ({ exists: (path: string) => files.has(path) || present.includes(path), read: (path: string) => files.get(path)! });
    expect(checkSentinelInstall("linux", "/home/vela", fs([spec.node, spec.script, timer]))).toMatchObject({ status: "ok", unit });
    expect(checkSentinelInstall("linux", "/home/vela", fs([spec.node, timer]))).toMatchObject({ status: "stale", missing: ["/srv/omb/cli.js"] });
    // the service without its timer never runs
    expect(checkSentinelInstall("linux", "/home/vela", fs([spec.node, spec.script]))).toMatchObject({ status: "stale", missing: [timer] });
    expect(checkSentinelInstall("darwin", "/Users/vela", fs([]))).toEqual({ status: "not_installed", unit: "/Users/vela/Library/LaunchAgents/com.unelora.sentinel.plist" });
    files.set(unit, "garbage");
    expect(checkSentinelInstall("linux", "/home/vela", fs([]))).toEqual({ status: "unreadable", unit });
    expect(checkSentinelInstall("win32", "C:\\Users\\vela", fs([]))).toEqual({ status: "unsupported" });
  });
});
