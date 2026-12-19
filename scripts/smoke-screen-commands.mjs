// Real screen orders on a window of its own: scroll, type, zoom, pointing at a button and private mode, through the
// same path a lent computer uses. Usage: node scripts/smoke-screen-commands.mjs <cua-driver>. It takes the keyboard
// while it runs, so use it on a CI desktop. On Linux it needs a display and a window manager.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { frontApp } from "../electron/app-usage.mjs";
import { createPrivateScreen } from "../electron/private-screen.mjs";
import { thisComputer } from "../electron/quick-commands.mjs";
import { screenAnswer } from "../electron/screen-commands.mjs";
import { createSharedCua, executeSharedOperation } from "../electron/shared-computer-access.mjs";
import { pngPictures } from "./smoke-screen-pilot-png.mjs";

const driver = process.argv[2];
if (!driver) throw new Error("give the cua-driver to run");
const here = mkdtempSync(join(tmpdir(), "omb-sc-"));
const socket = process.platform === "win32" ? `\\\\.\\pipe\\omb-sc-${process.pid}` : join(here, "d.sock");
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const failures = [];
const check = (name, ok, seen) => { console.log(`${ok ? "ok  " : "FAIL"} ${name}: ${JSON.stringify(seen)}`); if (!ok) failures.push(name); };

const service = spawn(driver, ["serve", "--embedded", "--no-overlay", ...(process.platform === "darwin" ? ["--no-permissions-gate", "--no-automation-prompts"] : []), "--socket", socket, "--pid-file", join(here, "d.pid")], {
  stdio: ["pipe", "ignore", "inherit"], windowsHide: true, env: { ...process.env, CUA_DRIVER_EMBEDDED: "1", CUA_DRIVER_RS_TELEMETRY_ENABLED: "false", CUA_DRIVER_RS_UPDATE_CHECK: "false" },
});
const page = spawn(createRequire(import.meta.url)("electron"), [...(process.platform === "linux" ? ["--no-sandbox", "--force-renderer-accessibility"] : []), fileURLToPath(new URL("./smoke-screen-commands.window.cjs", import.meta.url))], {
  stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, OMB_SMOKE_USER_DATA: join(here, "user-data") },
});
const answers = createInterface({ input: page.stdout })[Symbol.asyncIterator]();
const line = async () => { for (;;) { const { value, done } = await answers.next(); if (done) throw new Error("the window closed"); if (value.startsWith("{")) return JSON.parse(value); } };
let port;
const state = async () => { await delay(900); return (await fetch(`http://127.0.0.1:${port}/`)).json(); };
const watchdog = setTimeout(() => { console.error("timed out"); service.kill(); page.kill(); process.exit(1); }, 240_000);

let cua;
try {
  let pid;
  ({ pid, port } = await line());
  await delay(3_000);
  const privacy = createPrivateScreen({ file: join(here, "private-screen.json") });
  const marks = [];
  const guide = { show: async (mark) => { marks.push(mark); }, clear() {} };
  const open = async () => (cua ??= createSharedCua({ mcpCommand: driver, mcpArgs: ["mcp", "--embedded", "--socket", socket] }, { guide, privacy }));
  const run = (operation) => executeSharedOperation({ enabled: true, computer: true, terminal: true, folders: [] }, operation, AbortSignal.timeout(30_000), (...args) => listening(...args), undefined, privacy);
  const heard = [];
  const told = open;
  const listening = async () => {
    const real = await told();
    return { windows: real.windows, call: async (operation, signal) => {
      const answer = await real.call(operation, signal);
      heard.push(`${operation.tool_name} ${JSON.stringify(operation.arguments).slice(0, 160)} -> ${JSON.stringify(answer.structuredContent ?? answer.content).slice(0, 400)}`);
      return answer;
    } };
  };
  const call = (tool_name, args = {}) => run({ action: "computer_call", tool_name, arguments: args });
  const order = async (fields) => { heard.length = 0; try { return (await run({ action: "quick_command", arguments: { language: "es", ...fields } })).content[0].text; } catch (error) { return `ERROR ${error.message}`; } finally { for (const one of heard) console.log(`     ${one}`); } };

  const { windows } = screenAnswer(await call("list_windows", { on_screen_only: true }));
  console.log("windows", JSON.stringify(windows.slice(0, 8)));
  const mine = windows.find((one) => one.pid === pid);
  check("the window is listed", Boolean(mine), mine ?? null);
  const front = [...windows].sort((one, other) => other.z_index - one.z_index)[0];
  check("the highest z_index is the window in front", front?.pid === pid, front ?? null);
  check("the window in front gives its title", typeof front?.title === "string" && front.title.length > 0, front?.title ?? null);

  console.log("before", JSON.stringify(await state()));
  let said = await order({ kind: "type", text: "¡Hola, Añá!" });
  let now = await state();
  check("types accents and sends nothing", now.typed === "¡Hola, Añá!", { said, ...now });
  said = await order({ kind: "scroll", direction: "down", pages: 2 });
  const down = await state();
  check("scrolls down", down.y > now.y + 200, { said, ...down });
  said = await order({ kind: "scroll", direction: "up", pages: "little" });
  now = await state();
  check("scrolls up a little", now.y < down.y && now.y > 0, { said, ...now });
  said = await order({ kind: "shortcut", name: "zoom_in" });
  now = await state();
  check("zooms in", now.zoom > 0, { said, ...now });
  said = await order({ kind: "shortcut", name: "zoom_out" });
  now = await state();
  check("zooms out", now.zoom === 0, { said, ...now });

  said = await order({ kind: "click", name: "Botón de prueba" });
  now = await state();
  check("clicks the button named", now.pressed === 1, { said, ...now });
  said = await order({ kind: "click", name: "Eliminar prueba" });
  now = await state();
  check("leaves a delicate button alone", now.pressed === 1 && /may send/u.test(said), { said, ...now });
  said = await order({ kind: "shortcut", name: "escape" });
  now = await state();
  check("presses a single key", now.seen.includes("keydown:Escape"), { said, ...now });

  const turns = [];
  const scripted = (lines) => async function* plan(turn) {
    turns.push(turn);
    const n = (label) => turn.elements.find((one) => one.label === label)?.n;
    for (const line of lines(turns.length, n)) yield `${line}\n`;
  };
  const pilot = (task, lines, confirmed) => executeSharedOperation({ enabled: true, computer: true, terminal: true, folders: [] },
    { action: "screen_pilot", arguments: { task, ...(confirmed ? { confirmed } : {}) } }, AbortSignal.timeout(60_000), (...args) => listening(...args), undefined, privacy, undefined, undefined,
    { image: pngPictures, cursor: () => ({ x: 0, y: 0 }), plan: scripted(lines), say: (text) => spoken.push(text) })
    .then((answer) => answer.content[0].text, (error) => `ERROR ${error.message}`);
  const spoken = [];
  const before = now.pressed;
  said = await pilot("toca el botón de prueba y luego elimina", (turn, n) => turn === 1
    ? ['say "Voy a tocar el botón"', `click #${n("Botón de prueba")}`]
    : [`click #${n("Eliminar prueba")}`]);
  now = await state();
  check("the pilot sees the real elements", turns[0]?.elements.some((one) => one.label === "Botón de prueba") && turns[0].image.length > 1000, turns[0]?.elements.slice(0, 6) ?? null);
  check("the pilot clicks a named element", now.pressed === before + 1, { said, ...now });
  check("the pilot stops before deleting and asks", /^Se detuvo antes de «click #\d+»/u.test(said) && now.pressed === before + 1, said);
  check("the pilot speaks while it works", spoken.includes("Voy a tocar el botón"), spoken);
  turns.length = 0;
  said = await pilot("escribe piloto en el campo", () => {
    const field = turns.at(-1).elements.find((one) => /text|edit|entry/iu.test(one.role ?? ""));
    return [`click #${field?.n}`, 'type "piloto"', "done"];
  });
  now = await state();
  check("the pilot clicks the field and types", said.startsWith("Listo en ") && now.typed.includes("piloto"), { said, roles: turns[0]?.elements.map((one) => one.role), ...now });

  const at = { pid, window_id: mine?.window_id };
  try {
    await call("show_on_screen", { ...at, name: "guardar", text: "Toca aquí" });
    const { x, y, width, height } = marks[0].box;
    const unit = process.platform === "win32" ? now.scale : 1;
    const near = (one, other) => Math.abs(one - other) <= 6;
    check("points at the button", near(x / unit, now.bounds.x + 300) && near(y / unit, now.bounds.y + 20) && near(width / unit, 120) && near(height / unit, 30), { box: marks[0].box, window: now.bounds, scale: now.scale });
  } catch (error) { check("points at the button", false, error.message); }

  said = await order({ kind: "only_app", app: mine?.app_name ?? "" });
  check("private mode names the app", privacy.app() === mine?.app_name, said);
  check("it lists only that app", screenAnswer(await call("list_windows")).windows.every((one) => one.app_name === mine?.app_name), "");
  check("it still reads that window", !(await call("get_window_state", at)).isError, "");
  check("it refuses the whole screen", await call("get_desktop_state").then(() => false, (error) => /Private mode/u.test(error.message)), "");
  await order({ kind: "all_apps" });
  check("private mode ends", privacy.app() === null, "");

  const opened = async () => screenAnswer(await call("list_windows")).windows.map((one) => one.app_name);
  if (process.platform === "win32") {
    said = await order({ kind: "health" });
    check("says how the computer is", /Disco: quedan/u.test(said), said);
    // A CI desktop may have no sound output or battery; then the order must fail rather than claim it was done.
    console.log("sound and battery", JSON.stringify([await order({ kind: "volume", to: 30 }), await order({ kind: "battery" })]));
    said = await order({ kind: "open", app: "notepad" });
    await delay(4_000);
    check("opens Notepad", (await opened()).some((one) => /^notepad\.exe$/iu.test(one)), said);
    said = await order({ kind: "close", app: "bloc de notas" });
    check("closes Notepad", !(await opened()).some((one) => /^notepad\.exe$/iu.test(one)), said);
  }
  // These change what opens at sign-in, so only on a CI machine that is thrown away.
  if (process.env.CI && process.platform !== "darwin") {
    const front = await frontApp().catch((error) => `ERROR ${error.message}`);
    check("names the app in front", typeof front === "string" && front.length > 0 && !front.startsWith("ERROR"), front ?? "");
    const app = process.platform === "win32" ? "notepad" : thisComputer.apps()[0]?.name;
    if (app) {
      said = await order({ kind: "startup_add", app });
      check("sets an app to open at startup", /se abrirá/u.test(said), said);
      said = await order({ kind: "startup_list" });
      check("lists what opens at startup", said.toLowerCase().includes(app.toLowerCase()), said);
      said = await order({ kind: "startup_remove", app });
      check("takes it out again", /ya no se abrirá/u.test(said), said);
    }
  }
  if (process.platform !== "darwin") {
    said = await order({ kind: "close", app: mine.app_name });
    check("closes the app", !(await opened()).includes(mine.app_name) && /cerré/u.test(said), said);
  }
} catch (error) {
  failures.push("crashed"); console.error(error);
} finally {
  clearTimeout(watchdog);
  cua?.close(); page.kill(); service.kill();
  await delay(1_000);
  try { rmSync(here, { recursive: true, force: true, maxRetries: 5 }); } catch {}
}
console.log(failures.length ? `smoke:screen-commands FAILED: ${failures.join(", ")}` : "smoke:screen-commands OK");
process.exit(failures.length ? 1 : 0);
