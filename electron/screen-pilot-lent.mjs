import { createFrameRing } from "./screen-pilot-frames.mjs";
import { runScreenPilot } from "./screen-pilot.mjs";
import { frontWindow, screenAnswer } from "./screen-commands.mjs";

const PICTURE_EDGE = 1280;
const POINTER_SLACK = 8;
const MAX_ELEMENTS = 300;
const LOOK_MS = 250;

/** One screen_pilot job on this computer: it watches the window in front, asks the job's bot for orders and carries them
 * out until the bot is done, an order needs the person's yes, or the person takes the mouse. `call(tool, args)` goes
 * through the lent screen's own checks; `plan(turn)` streams the bot's orders from the server. */
export async function pilotOnScreen({ task, confirmed }, { call, plan, image, cursor, signal, say = () => {}, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now }) {
  const screen = async (tool, args) => screenAnswer(await call(tool, args));
  let pointer = cursor();
  const acting = async (tool, args) => {
    const answer = await screen(tool, args);
    pointer = cursor();
    return answer;
  };

  const ring = createFrameRing({
    toGrid: (shot) => shot.grid,
    now,
    capture: async () => {
      const front = await frontWindow(screen);
      const { pid, window_id } = front.at;
      const raw = await call("get_window_state", { pid, window_id, include_accessibility_tree: false, max_dimension: PICTURE_EDGE });
      screenAnswer(raw);
      const picture = raw?.content?.find?.((part) => part?.type === "image" && typeof part.data === "string");
      if (!picture) throw new Error("the window in front cannot be seen");
      const png = Buffer.from(picture.data, "base64");
      return { ...image.read(png), window: { pid, window_id, app: front.app, title: front.title }, elements: [] };
    },
  });
  const frames = {
    newest: () => ring.newest(),
    async waitChangeAfter(t, timeoutMs) {
      const until = now() + timeoutMs;
      while (true) {
        await ring.tick();
        const frame = ring.newest();
        if ((frame.changed && frame.at > t) || now() >= until || signal.aborted) return frame;
        await sleep(LOOK_MS);
      }
    },
  };

  async function* planned({ frame, history }) {
    const { elements = [] } = await screen("get_window_state", { pid: frame.window.pid, window_id: frame.window.window_id, tree_format: "elements", include_screenshot: false, max_elements: MAX_ELEMENTS });
    frame.elements = elements.filter((e) => typeof e?.element_token === "string").map((e, i) => ({ n: i + 1, token: e.element_token, label: e.label, role: e.role, frame: e.frame }));
    yield* plan({ task, platform: process.platform, image: frame.jpeg.toString("base64"), elements: frame.elements.map(({ n, role, label }) => ({ n, role, label })), history });
  }

  await ring.tick();
  const outcome = await runScreenPilot({
    task, confirmed, plan: planned, frames, sleep, onSay: say,
    screen: (tool, args) => (tool === "get_window_state" ? screen(tool, args) : acting(tool, args)),
    stopped: () => signal.aborted,
    cursorMoved: async () => { const at = cursor(); return Math.hypot(at.x - pointer.x, at.y - pointer.y) > POINTER_SLACK; },
  });
  return pilotReport(outcome, ring.newest()?.window.app ?? "la pantalla");
}

function pilotReport({ status, said, did, ask }, app) {
  const done = did.length ? ` Hecho hasta ahora: ${did.join("; ")}.` : "";
  const spoken = said.length ? ` Ya le dijiste: ${said.map((s) => `«${s}»`).join(" ")}.` : "";
  switch (status) {
    case "done": return `Listo en ${app}.${done}${spoken}`;
    case "ask": return `Se detuvo antes de «${ask}» en ${app}, que puede enviar, pagar, borrar o escribir una contraseña. Pregúntale a la persona; si dice que sí, llama otra vez a screen_pilot con la misma tarea y confirmed: ${JSON.stringify(ask)}.${done}`;
    case "paused": return `En pausa: la persona movió el mouse en ${app}. Pregúntale si sigue.${done}`;
    case "stopped": return `Detenido por la persona.${done}`;
    case "limit": return `Paró al llegar al tope de acciones o de tiempo en ${app}.${done}`;
    default: return `No pudo avanzar en ${app}: el modelo no dio órdenes que la computadora entienda.${done}`;
  }
}
