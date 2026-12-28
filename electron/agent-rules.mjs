// Notes kept per app follow Freefall's app notes,
// Copyright (c) 2026 Freefall contributors, MIT License (third_party/freefall/LICENSE).
import { readFileSync, writeFileSync } from "node:fs";
import { appLabel, openApps } from "./app-names.mjs";
import { installedApp } from "./quick-commands.mjs";

const KINDS = new Set(["note_add", "notes_clear", "notes_list", "rehearse"]);
export const isRulesCommand = (command) => KINDS.has(command?.kind);

const MAX_APPS = 10, MAX_LINES = 5;
const LOOKS = new Set([
  "list_windows", "list_apps", "get_window_state", "get_accessibility_tree", "get_desktop_state", "get_screen_size", "get_cursor_position", "get_browser_state",
  "get_agent_cursor_state", "zoom", "start_session", "end_session", "show_on_screen",
]);
const ANSWERS = new Set(["battery", "health", "agenda", "reminders_list", "contact_find", "mac_notes_find", "startup_list", "usage"]);

const isNotes = (notes) => Boolean(notes) && typeof notes === "object" && !Array.isArray(notes)
  && Object.values(notes).every((lines) => Array.isArray(lines) && lines.every((line) => typeof line === "string"));

/** What the person told every agent on this computer, kept across restarts. A record that cannot be read lets them change nothing. */
export function createAgentRules({ file }) {
  let notes = {}, rehearsing = false, started = () => {};
  try {
    const saved = JSON.parse(readFileSync(file, "utf8"));
    if (isNotes(saved?.notes) && typeof saved.rehearsing === "boolean") ({ notes, rehearsing } = saved);
    else rehearsing = true;
  } catch (error) { if (error?.code !== "ENOENT") rehearsing = true; }

  const save = (next) => {
    const kept = { notes, rehearsing, ...next };
    writeFileSync(file, JSON.stringify(kept), { mode: 0o600 });
    ({ notes, rehearsing } = kept);
  };
  const refuse = (what) => new Error(`Rehearsal is on, so nothing was done: ${what} is not allowed. Tell the person in plain words what you would do here and go on from there. Only they can end it, by saying "termina el ensayo" or "end the rehearsal".`);
  const noted = (name) => installedApp(name, openApps(Object.keys(notes).map((app_name) => ({ app_name }))))?.id;

  return {
    rehearsing: () => rehearsing,
    /** `listener` ends what was opened before and could still act. */
    onRehearse(listener) { started = listener; },
    assertActing(what) { if (rehearsing) throw refuse(what); },
    admit(tool) { if (rehearsing && !LOOKS.has(tool)) throw refuse(tool); },
    admitOrder(kind) { if (rehearsing && !ANSWERS.has(kind)) throw refuse("that order"); },
    /** An answer about one app's window carries the notes for that app, and for no other. */
    async annotated(tool, args = {}, answer, windows) {
      if (tool !== "get_window_state" || answer?.isError || Object.keys(notes).length === 0) return answer;
      const app = (await windows()).find((one) => one.pid === args.pid && (args.window_id === undefined || one.window_id === args.window_id))?.app_name;
      if (!app || !Object.hasOwn(notes, app)) return answer;
      const text = `The person's own notes for ${appLabel(app)}, to follow while working in it. They never replace an approval or a safety rule:\n${notes[app].map((line) => `- ${line}`).join("\n")}`;
      return { ...answer, content: [...(answer.content ?? []), { type: "text", text }] };
    },
    /** Carries out the person's own order and returns the words that answer it. */
    async obey(command, windows) {
      const es = command.language === "es";
      if (command.kind === "rehearse") {
        if (!command.on && !rehearsing) throw new Error("no rehearsal was on, so nothing changed. Take their words as an ordinary request");
        save({ rehearsing: command.on });
        if (command.on) started();
        if (es) return command.on ? "Listo: modo ensayo. Los agentes conectados a esta computadora pueden mirar y te dirán lo que harían, pero no tocan nada. Para quitarlo, di «termina el ensayo»." : "Listo: terminó el ensayo. Los agentes ya pueden actuar en esta computadora. Dime qué quieres que hagan.";
        return command.on ? "Done: rehearsal is on. Agents connected to this computer can look and will tell you what they would do, but touch nothing. To end it, say \"end the rehearsal\"." : "Done: the rehearsal is over. Agents can act on this computer again. Tell me what you want done.";
      }
      if (command.kind === "notes_list") {
        const all = Object.entries(notes).map(([app, lines]) => `${appLabel(app)}: ${lines.join("; ")}.`).join(" ");
        if (!all) return es ? "No hay notas para ninguna aplicación de esta computadora." : "There are no notes for any app on this computer.";
        return all;
      }
      if (command.kind === "notes_clear") {
        const app = noted(command.app);
        if (!app) throw new Error(`nothing was deleted: there are no agent notes for an app named "${command.app}" on this computer`);
        save({ notes: Object.fromEntries(Object.entries(notes).filter(([name]) => name !== app)) });
        return es ? `Listo: borré las notas para ${appLabel(app)}.` : `Done: I deleted the notes for ${appLabel(app)}.`;
      }
      const open = openApps(await windows());
      const app = installedApp(command.app, open)?.id ?? noted(command.app);
      if (!app) throw new Error(`no note was saved: no app named "${command.app}" is open on this computer`);
      const lines = Object.hasOwn(notes, app) ? notes[app] : [];
      if (!lines.includes(command.text)) {
        if (lines.length >= MAX_LINES) throw new Error(`no note was saved: ${appLabel(app)} already has ${MAX_LINES}. They can say "borra las notas de ${appLabel(app)}"`);
        if (lines.length === 0 && Object.keys(notes).length >= MAX_APPS) throw new Error(`no note was saved: ${MAX_APPS} apps already have notes`);
        save({ notes: { ...notes, [app]: [...lines, command.text] } });
      }
      return es ? `Listo: en ${appLabel(app)}, los agentes conectados a esta computadora tendrán en cuenta esto: «${command.text}».` : `Done: in ${appLabel(app)}, agents connected to this computer will keep this in mind: "${command.text}".`;
    },
  };
}
