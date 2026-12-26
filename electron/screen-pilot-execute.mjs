const MODIFIERS = new Set(["cmd", "command", "ctrl", "control", "alt", "option", "shift", "fn", "meta", "super", "win"]);
const CLICKS = { click: "click", double: "double_click", right: "right_click" };

function element(cmd, frame) {
  const found = frame.elements.find((e) => e.n === cmd.element);
  if (!found) throw new Error(`no hay elemento ${cmd.element} en esta pantalla`);
  return found;
}

/** Carries out one order on the window of `frame` through `screen(tool, args)` and returns what it did, in a few words. */
export async function executeCommand(cmd, frame, screen, { sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const win = { pid: frame.window.pid, window_id: frame.window.window_id, delivery_mode: "foreground" };
  switch (cmd.verb) {
    case "click":
    case "double":
    case "right": {
      if (cmd.element !== undefined) {
        const found = element(cmd, frame);
        await screen(CLICKS[cmd.verb], { ...win, element_token: found.token });
        return `${cmd.verb} en «${found.label ?? cmd.element}»`;
      }
      await screen(CLICKS[cmd.verb], { ...win, x: cmd.x, y: cmd.y });
      return `${cmd.verb} en ${cmd.x},${cmd.y}`;
    }
    case "type":
      await screen("type_text", { ...win, text: cmd.text });
      return `escribí «${cmd.text}»`;
    case "press":
      if (cmd.keys.length === 1 && !MODIFIERS.has(cmd.keys[0])) await screen("press_key", { ...win, key: cmd.keys[0] });
      else await screen("hotkey", { ...win, keys: cmd.keys });
      return `presioné ${cmd.keys.join("+")}`;
    case "scroll":
      await screen("scroll", { ...win, direction: cmd.direction, amount: cmd.amount, by: "line" });
      return `bajé ${cmd.direction} ${cmd.amount}`;
    case "drag":
      await screen("drag", { ...win, from_x: cmd.x, from_y: cmd.y, to_x: cmd.to.x, to_y: cmd.to.y });
      return "arrastré";
    case "wait":
      await sleep(cmd.seconds * 1000);
      return `esperé ${cmd.seconds} s`;
    default:
      return cmd.verb === "say" ? cmd.text : "";
  }
}
