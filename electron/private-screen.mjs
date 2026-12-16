// Keeping the agents to one app follows Freefall's Private mode,
// Copyright (c) 2026 Freefall contributors, MIT License (third_party/freefall/LICENSE).
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { appLabel, openApps } from "./app-names.mjs";
import { installedApp } from "./quick-commands.mjs";
import { screenAnswer } from "./screen-commands.mjs";

export const isPrivacyCommand = (command) => command?.kind === "only_app" || command?.kind === "all_apps";

const ANYWHERE = new Set(["get_screen_size", "start_session", "end_session", "get_agent_cursor_state", "set_agent_cursor_enabled", "set_agent_cursor_motion"]);
const IN_A_WINDOW = new Set(["get_window_state", "zoom", "click", "double_click", "right_click", "drag", "scroll", "hotkey", "press_key", "type_text", "set_value", "bring_to_front", "show_on_screen"]);
const COMMAND_KEYS = new Set(["cmd", "command", "meta", "super", "win", "windows", "ctrl", "control", "alt", "option"]);
/** Combinations the system takes for itself: another app, the launcher, another desktop or a picture of the whole screen. */
const SYSTEM_KEYS = new Set(["tab", "space", "left", "right", "up", "down", "3", "4", "5", "printscreen", "print_screen"]);

function leavesTheApp({ keys = [], key, modifiers = [] }) {
  const pressed = [...keys, ...modifiers, ...(key === undefined ? [] : [key])].map((one) => one.toLowerCase());
  const held = new Set(pressed.filter((one) => COMMAND_KEYS.has(one)));
  const own = pressed.filter((one) => !held.has(one) && one !== "shift");
  if (own.some((one) => one.startsWith("print"))) return true;
  if (held.size === 0) return false;
  return own.some((one) => ["tab", "space", " "].includes(one) || (SYSTEM_KEYS.has(one) && (pressed.includes("shift") ? /^\d$/u.test(one) : (held.has("ctrl") || held.has("control")) && !/^\d$/u.test(one))));
}

/** The one app the person lets agents see on this computer, kept across restarts. A record that cannot be read lets them see none. */
export function createPrivateScreen({ file }) {
  let app = null, changes = 0, limited = () => {};
  try {
    const saved = JSON.parse(readFileSync(file, "utf8"));
    app = typeof saved?.app === "string" ? saved.app : "";
  } catch (error) { if (error?.code !== "ENOENT") app = ""; }

  const refuse = (what) => new Error(`Private mode is on: the person lets you see and use only ${app ? appLabel(app) : "no app"} on this computer. ${what} Only they can end it, by saying "puedes ver todo otra vez" or "turn off private mode".`);

  return {
    app: () => app,
    changes: () => changes,
    /** `listener` ends what was opened before and shows more than the one app. */
    onLimited(listener) { limited = listener; },
    /** Anything that could show or reach the rest of the screen without naming a window. */
    assertOff(what) { if (app !== null) throw refuse(what); },
    /** Rejects a call that is not about the one app's own windows. `windows()` lists what is open now. */
    async admit(tool, args = {}, windows) {
      if (app === null || tool === "list_windows" || ANYWHERE.has(tool)) return;
      if (tool === "show_on_screen" && args.clear === true) return;
      if (tool === "launch_app" && args.name === app && args.urls === undefined && args.bundle_id === undefined) return;
      if (!IN_A_WINDOW.has(tool) || args.scope === "desktop") throw refuse(`${tool} reaches beyond it.`);
      if (leavesTheApp(args)) throw refuse("That key combination leaves it.");
      if (!Number.isSafeInteger(args.pid) || !Number.isSafeInteger(args.window_id)) throw refuse("Give the pid and window_id of one of its windows, from list_windows.");
      const target = (await windows()).find((one) => one.pid === args.pid && one.window_id === args.window_id);
      if (!target || target.app_name !== app) throw refuse("That window is not one of its windows.");
    },
    /** A list of windows names the one app's only. */
    shown(result) {
      if (app === null || result?.isError) return result;
      const windows = (screenAnswer(result).windows ?? []).filter((one) => one.app_name === app);
      return { content: [{ type: "text", text: JSON.stringify({ windows, private_mode: app }) }], structuredContent: { windows } };
    },
    /** Carries out the person's own order and returns the words that answer it. */
    async obey(command, windows) {
      const es = command.language === "es";
      if (command.kind === "all_apps") {
        rmSync(file, { force: true });
        app = null; changes += 1;
        return es ? "Listo: quité el modo privado. Los agentes conectados a esta computadora ya pueden ver todas las aplicaciones." : "Done: private mode is off. Agents connected to this computer can see every app again.";
      }
      const open = openApps(await windows());
      const found = installedApp(command.app, open);
      if (!found) throw new Error(`private mode was NOT changed, because no app named "${command.app}" is open on this computer. Do not tell the person it is on`);
      writeFileSync(file, JSON.stringify({ app: found.id }), { mode: 0o600 });
      app = found.id; changes += 1;
      limited();
      return es ? `Listo: los agentes conectados a esta computadora solo pueden ver y usar ${appLabel(app)}. Para quitarlo, di «puedes ver todo otra vez».`
        : `Done: agents connected to this computer can see and use only ${appLabel(app)}. To end it, say "turn off private mode".`;
    },
  };
}
