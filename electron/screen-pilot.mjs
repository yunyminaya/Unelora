// The planner loop follows Freefall's brain loop (src/freefall/brain/loop.py): each complete line runs while the model is
// still writing, a rejected line drops the rest of its turn, and the next turn looks at the frame after the last action.
// Copyright (c) 2026 Freefall contributors, MIT License (third_party/freefall/LICENSE).
import { MUTATING, createLineSplitter, parseLine } from "./screen-pilot-commands.mjs";
import { executeCommand } from "./screen-pilot-execute.mjs";
import { riskOf } from "./screen-pilot-risk.mjs";

const MAX_IDLE_TURNS = 3;
const SETTLE_MS = 1500;

function under(cmd, frame) {
  if (cmd.element !== undefined) return frame.elements.find((e) => e.n === cmd.element);
  if (cmd.x === undefined) return undefined;
  return frame.elements.find(({ frame: f }) => f && cmd.x >= f.x && cmd.x <= f.x + f.w && cmd.y >= f.y && cmd.y <= f.y + f.h);
}

async function* lines(stream) {
  const split = createLineSplitter();
  for await (const chunk of stream) yield* split.push(chunk);
  yield* split.end();
}

/** Works on the screen until the model writes `done`, a risky order needs the person's yes, the person stops it, or a
 * limit is reached. `plan(turn)` streams the model's text for one turn. */
export async function runScreenPilot({
  task, confirmed, plan, frames, screen, stopped = () => false, cursorMoved = async () => false, onSay = () => {},
  maxActions = 200, maxMs = 120_000, now = Date.now, sleep,
}) {
  const started = now();
  const history = [];
  const said = [];
  const did = [];
  let actions = 0;
  let idle = 0;
  let frame = frames.newest() ?? await frames.waitChangeAfter(-Infinity, SETTLE_MS);
  const end = (status, extra = {}) => ({ status, said, did, ...extra });

  while (true) {
    if (now() - started > maxMs) return end("limit");
    let ran = 0;
    let lastAction = null;
    let finished = null;
    for await (const line of lines(plan({ task, frame, history }))) {
      const cmd = parseLine(line);
      if (cmd.rejected) {
        history.push(`rejected ${JSON.stringify(cmd.raw)}: ${cmd.reason}`);
        break;
      }
      if (cmd.verb === "done") { finished = end("done"); break; }
      if (stopped()) { finished = end("stopped"); break; }
      if (await cursorMoved()) { finished = end("paused"); break; }
      const target = under(cmd, frame);
      if (riskOf(cmd, { app: frame.window.app, title: frame.window.title, elementLabel: target?.label, elementRole: target?.role }) === "ask" && cmd.raw !== confirmed) {
        finished = end("ask", { ask: cmd.raw });
        break;
      }
      if (MUTATING.has(cmd.verb) && actions >= maxActions) { finished = end("limit"); break; }
      try {
        const text = await executeCommand(cmd, frame, screen, sleep ? { sleep } : undefined);
        if (cmd.verb === "say") { said.push(text); onSay(text); } else if (text) did.push(text);
      } catch (error) {
        history.push(`failed ${JSON.stringify(cmd.raw)}: ${error.message}`);
        break;
      }
      ran += 1;
      if (MUTATING.has(cmd.verb)) { actions += 1; lastAction = now(); }
    }
    if (finished) return finished;
    if (did.length) history.push(`done so far: ${did.slice(-4).join("; ")}`);
    idle = ran ? 0 : idle + 1;
    if (idle >= MAX_IDLE_TURNS) return end("failed");
    frame = lastAction === null ? frames.newest() : await frames.waitChangeAfter(lastAction - 1, SETTLE_MS);
  }
}
