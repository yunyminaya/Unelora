import { execFile } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { appLabel } from "./app-names.mjs";
import { windowsFrontApp } from "./windows-system.mjs";

const KINDS = new Set(["usage", "usage_count", "usage_clear"]);
export const isUsageCommand = (command) => KINDS.has(command?.kind);
export const USAGE_WHEN = new Set(["today", "yesterday", "week"]);

const EVERY_MS = 60_000, AWAY_SECONDS = 120, KEPT_DAYS = 30, SPOKEN = 6;

const run = (command, args, signal) => new Promise((resolve, reject) => {
  execFile(command, args, { signal, timeout: 15_000, windowsHide: true }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
});

/** The name of the app in front, with no permission asked: never its windows, titles or addresses. */
export async function frontApp(platform = process.platform, ask = run) {
  if (platform === "darwin") {
    const front = (await ask("/usr/bin/lsappinfo", ["front"])).trim();
    return /^\s*"(?:(?:LSDisplayName|name)"\s*=\s*")?(.+?)"/u.exec(await ask("/usr/bin/lsappinfo", ["info", "-only", "name", front]))?.[1];
  }
  if (platform === "win32") return windowsFrontApp(ask);
  const id = /0x[0-9a-f]+/u.exec(await ask("xprop", ["-root", "_NET_ACTIVE_WINDOW"]))?.[0];
  return id && /=.*"(.+?)"\s*$/mu.exec(await ask("xprop", ["-id", id, "WM_CLASS"]))?.[1];
}

const dayOf = (at) => { const date = new Date(at); return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((part) => String(part).padStart(2, "0")).join("-"); };
const isDays = (days) => Boolean(days) && typeof days === "object" && Object.values(days).every((apps) => Boolean(apps) && typeof apps === "object" && Object.values(apps).every(Number.isFinite));

/** Minutes each app was in front, counted only after the person asks and kept only in `file` on this computer. */
export function createAppUsage({ file, idleSeconds, front = frontApp, now = Date.now, setInterval: every = setInterval, clearInterval: stop = clearInterval }) {
  let on = false, days = {}, timer = null;
  try {
    const saved = JSON.parse(readFileSync(file, "utf8"));
    if (isDays(saved?.days)) ({ days } = saved);
    on = saved?.on === true;
  } catch { /* nothing counted yet */ }
  const save = () => writeFileSync(file, JSON.stringify({ on, days }), { mode: 0o600 });
  const look = async () => {
    try {
      if (idleSeconds() >= AWAY_SECONDS) return;
      const app = await front();
      if (!app || !on) return;
      const today = dayOf(now()), name = appLabel(app);
      const apps = new Map(Object.entries(days[today] ?? {}));
      apps.set(name, (apps.get(name) ?? 0) + 1);
      days = Object.fromEntries(Object.entries({ ...days, [today]: Object.fromEntries(apps) }).sort().slice(-KEPT_DAYS));
      save();
    } catch { /* that minute is not counted */ }
  };
  const start = () => { timer ??= every(look, EVERY_MS); timer.unref?.(); };
  if (on) start();

  return {
    look,
    async obey(command) {
      const es = command.language === "es";
      if (command.kind === "usage_clear") {
        days = {};
        if (on) save(); else rmSync(file, { force: true });
        return es ? "Listo: borré la cuenta del tiempo de cada aplicación." : "Done: I deleted the time counted for each app.";
      }
      if (command.kind === "usage_count") {
        if (command.on && !await front()) throw new Error("nothing is being counted: this computer does not say which app is in front");
        on = command.on;
        save();
        if (on) { start(); return es ? "Listo: desde ahora cuento cuánto usas cada aplicación. Solo guardo el nombre y los minutos, en esta computadora, por 30 días. Para parar, di «deja de contar las aplicaciones»." : "Done: from now on I count how long you use each app. Only its name and minutes are kept, on this computer, for 30 days. To stop, say \"stop counting apps\"."; }
        stop(timer); timer = null;
        return es ? "Listo: ya no cuento cuánto usas cada aplicación." : "Done: I no longer count how long you use each app.";
      }
      const wanted = command.when === "week" ? Array.from({ length: 7 }, (_, back) => back) : [command.when === "yesterday" ? 1 : 0];
      const total = new Map();
      for (const back of wanted) {
        const date = new Date(now()); date.setDate(date.getDate() - back);
        for (const [app, minutes] of Object.entries(days[dayOf(date)] ?? {})) total.set(app, (total.get(app) ?? 0) + minutes);
      }
      const which = { today: es ? "Hoy" : "Today", yesterday: es ? "Ayer" : "Yesterday", week: es ? "En los últimos siete días" : "In the last seven days" }[command.when];
      if (!total.size) {
        if (!on) return es ? "Todavía no cuento cuánto usas cada aplicación. Para empezar, di «empieza a contar las aplicaciones»." : "I am not counting how long you use each app yet. To start, say \"start counting apps\".";
        return es ? `${which} todavía no hay nada contado.` : `${which} nothing has been counted yet.`;
      }
      const long = (minutes) => [minutes >= 60 ? `${Math.floor(minutes / 60)} h` : "", minutes % 60 ? `${minutes % 60} min` : ""].filter(Boolean).join(" ");
      return `${which}: ${[...total].sort((a, b) => b[1] - a[1]).slice(0, SPOKEN).map(([app, minutes]) => `${app}, ${long(minutes)}`).join("; ")}.`;
    },
  };
}
