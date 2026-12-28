import { NEEDS_JUDGMENT, RETURN_SENDS, bare } from "./screen-commands.mjs";

const PRESSES = new Set(["click", "double"]);
const RETURN = new Set(["return", "enter"]);

/** "ask" when the order may send, pay, delete, agree to something or type a password: the person says yes first. */
export function riskOf(cmd, { app = "", title = "", elementLabel = "", elementRole = "" } = {}) {
  if (PRESSES.has(cmd.verb) && NEEDS_JUDGMENT.test(bare(elementLabel))) return "ask";
  if (cmd.verb === "press" && cmd.keys.some((key) => RETURN.has(key)) && RETURN_SENDS.test(bare(`${app} ${title}`))) return "ask";
  if (cmd.verb === "type" && /secure|password/i.test(elementRole)) return "ask";
  return "ok";
}
