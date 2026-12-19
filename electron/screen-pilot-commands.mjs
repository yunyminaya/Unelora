// The one-order-per-line language and its synonyms follow Freefall's commands (src/freefall/commands.py),
// Copyright (c) 2026 Freefall contributors, MIT License (third_party/freefall/LICENSE).
const SYNONYMS = {
  doubleclick: "double", double_click: "double", dblclick: "double",
  rightclick: "right", right_click: "right",
  key: "press", hotkey: "press", keypress: "press",
  sleep: "wait", finish: "done", write: "type",
};
const VERBS = new Set(["click", "double", "right", "drag", "scroll", "type", "press", "wait", "say", "done"]);
export const MUTATING = new Set(["click", "double", "right", "drag", "scroll", "type", "press"]);

const NUMBER = /^-?\d+(\.\d+)?$/;
const reject = (raw, reason) => ({ rejected: true, raw, reason });

function quoted(rest) {
  const match = /^"((?:[^"\\]|\\.)*)"$/.exec(rest);
  return match ? match[1].replace(/\\(.)/g, "$1") : null;
}

function target(verb, raw, args) {
  if (args.length === 1 && /^#\d+$/.test(args[0])) return { verb, raw, element: Number(args[0].slice(1)) };
  if (args.length === 2 && args.every((a) => NUMBER.test(a))) return { verb, raw, x: Number(args[0]), y: Number(args[1]) };
  return reject(raw, `${verb} needs #n or x y`);
}

/** One order, or `{ rejected, raw, reason }` when the line is not one. */
export function parseLine(line) {
  const raw = line.trim();
  const [head = "", ...words] = raw.split(/\s+/);
  const verb = SYNONYMS[head.toLowerCase()] ?? head.toLowerCase();
  if (!VERBS.has(verb)) return reject(raw, `unknown order "${head}"`);
  const rest = raw.slice(head.length).trim();
  switch (verb) {
    case "click":
    case "double":
    case "right":
      return target(verb, raw, words);
    case "drag":
      if (words.length === 4 && words.every((a) => NUMBER.test(a))) {
        const [x, y, tx, ty] = words.map(Number);
        return { verb, raw, x, y, to: { x: tx, y: ty } };
      }
      return reject(raw, "drag needs x y x y");
    case "scroll": {
      const [direction, amount = "1"] = words;
      if (!["up", "down", "left", "right"].includes(direction) || !/^\d+$/.test(amount)) return reject(raw, "scroll needs up|down|left|right and a count");
      return { verb, raw, direction, amount: Number(amount) };
    }
    case "type":
    case "say": {
      const text = quoted(rest);
      return text === null ? reject(raw, `${verb} needs its text in quotes`) : { verb, raw, text };
    }
    case "press": {
      const keys = rest.split("+").map((k) => k.trim().toLowerCase()).filter(Boolean);
      return keys.length && words.length === 1 ? { verb, raw, keys } : reject(raw, "press needs keys like cmd+s");
    }
    case "wait":
      return words.length === 1 && NUMBER.test(words[0]) ? { verb, raw, seconds: Number(words[0]) } : reject(raw, "wait needs seconds");
    default:
      return words.length ? reject(raw, "done takes nothing after it") : { verb, raw };
  }
}

/** Cuts streamed text into complete lines, skipping blank lines and markdown fences. */
export function createLineSplitter() {
  let carry = "";
  const keep = (lines) => lines.map((l) => l.trim()).filter((l) => l && !l.startsWith("```"));
  return {
    push(chunk) {
      const parts = (carry + chunk).split("\n");
      carry = parts.pop();
      return keep(parts);
    },
    end() {
      const last = carry;
      carry = "";
      return keep([last]);
    },
  };
}
