// Showing the person where to click without clicking follows Freefall's Guide mode,
// Copyright (c) 2026 Freefall contributors, MIT License (third_party/freefall/LICENSE).
import { screenAnswer } from "./screen-commands.mjs";

export const GUIDE_TOOL = "show_on_screen";
const MAX_SAID = 160;
const MAX_NAMES = 25;

export const GUIDE_LISTING = Object.freeze({
  name: GUIDE_TOOL,
  description: "Show the person where something is on their own screen, without clicking or typing anything: a ring is drawn around it with your words beside it. Use it when they ask how or where to do something themselves. Name the control as it appears in get_window_state; for something with no name give area instead. One thing at a time: show it, tell them in one short sentence what to do, end your turn, and when they say they did it look again and show the next. clear removes the ring.",
  inputSchema: {
    type: "object", additionalProperties: false,
    properties: {
      pid: { type: "integer", description: "From list_windows." },
      window_id: { type: "integer", description: "From list_windows." },
      name: { type: "string", maxLength: 200, description: "The control's visible name, such as Save." },
      area: {
        type: "object", additionalProperties: false, required: ["x", "y", "width", "height"],
        description: "Instead of name: a part of the window's screenshot, each number from 0 to 1 of its width or height.",
        properties: { x: { type: "number" }, y: { type: "number" }, width: { type: "number" }, height: { type: "number" } },
      },
      text: { type: "string", maxLength: MAX_SAID, description: "What to do here, in the person's language: Click here to save." },
      clear: { type: "boolean" },
    },
  },
});

const FIELDS = new Set(Object.keys(GUIDE_LISTING.inputSchema.properties));
const fraction = (value) => typeof value === "number" && value >= 0 && value <= 1;
const words = (value, max) => typeof value === "string" && value.trim().length > 0 && value.length <= max && !/\p{C}/u.test(value);

/** What is wrong with the arguments, or null. */
export function guideRefusal(args) {
  if (!args || typeof args !== "object" || Array.isArray(args)) return "show_on_screen: arguments must be an object";
  const unknown = Object.keys(args).find((key) => !FIELDS.has(key));
  if (unknown) return `show_on_screen: ${unknown.slice(0, 100)} is not an argument`;
  if (args.clear === true) return null;
  if (args.clear !== undefined && args.clear !== false) return "show_on_screen: clear is true or false";
  if (!Number.isSafeInteger(args.pid) || !Number.isSafeInteger(args.window_id)) return "show_on_screen: give the window's pid and window_id from list_windows";
  if (!words(args.text, MAX_SAID)) return `show_on_screen: give text, one line of at most ${MAX_SAID} characters`;
  if ((args.name === undefined) === (args.area === undefined)) return "show_on_screen: give either name or area";
  if (args.name !== undefined) return words(args.name, 200) ? null : "show_on_screen: name must be the control's visible name";
  const { x, y, width, height, ...rest } = args.area ?? {};
  const inside = [x, y, width, height].every(fraction) && width > 0 && height > 0 && x + width <= 1.001 && y + height <= 1.001;
  return inside && Object.keys(rest).length === 0 ? null : "show_on_screen: area needs x, y, width and height between 0 and 1, inside the window";
}

const plain = (text) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const within = ({ x, y }, box) => x >= box.x && y >= box.y && x < box.x + box.width && y < box.y + box.height;
const middle = (box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });

function named(elements, name) {
  const wanted = plain(name);
  const rank = (element) => {
    const label = plain(element.label);
    if (label === wanted) return 0;
    if (label.startsWith(wanted)) return 1;
    return label.includes(wanted) ? 2 : 3;
  };
  const operable = (element) => (element.actions ?? []).some((action) => action === "AXPress" || action === "AXConfirm" || action === "AXPick") ? 0 : 1;
  return elements.map((element) => ({ element, order: [rank(element), operable(element), element.box.width * element.box.height] }))
    .filter(({ order }) => order[0] < 3)
    .sort((one, other) => one.order[0] - other.order[0] || one.order[1] - other.order[1] || one.order[2] - other.order[2])[0]?.element;
}

/** Where to draw, in points of the whole desktop. Rejects with what the bot should do when the person could not see it. */
export async function guideMark(args, screen) {
  const { windows = [] } = await screen("list_windows", { on_screen_only: true });
  const window = windows.find((one) => one.pid === args.pid && one.window_id === args.window_id);
  if (!window?.bounds) throw new Error("That window is not on the screen now. Ask the person to open it or bring it to the front, then call list_windows again.");
  const { bounds } = window;
  let box;
  if (args.area) {
    box = { x: bounds.x + args.area.x * bounds.width, y: bounds.y + args.area.y * bounds.height, width: args.area.width * bounds.width, height: args.area.height * bounds.height };
  } else {
    const read = async (query) => {
      const { elements = [] } = await screen("get_window_state", { pid: args.pid, window_id: args.window_id, tree_format: "elements", include_screenshot: false, ...(query ? { query } : {}) });
      return elements.filter((one) => typeof one.label === "string" && one.label.trim() && one.frame?.w > 0 && one.frame?.h > 0)
        .map((one) => ({ label: one.label, actions: one.actions, box: { x: one.frame.x, y: one.frame.y, width: one.frame.w, height: one.frame.h } }));
    };
    const visible = (elements) => elements.filter((one) => within(middle(one.box), bounds));
    const found = await read(args.name);
    const all = found.length ? found : await read();
    const element = named(visible(all), args.name);
    if (!element && named(all, args.name)) throw new Error(`"${args.name}" is outside the visible part of the window. Ask the person to scroll to it, then show it again.`);
    if (!element) {
      const names = [...new Set(visible(all).filter((one) => one.actions?.includes("AXPress")).map((one) => one.label.slice(0, 60)))].slice(0, MAX_NAMES);
      throw new Error(`Nothing in this window is named "${args.name}".${names.length ? ` It has: ${names.join("; ")}.` : ""} Use one of those names, or area.`);
    }
    box = element.box;
  }
  const spot = middle(box);
  const cover = windows.find((one) => one !== window && one.bounds && Number.isInteger(one.z_index) && one.z_index > window.z_index && within(spot, one.bounds));
  if (cover) throw new Error(`${cover.app_name} covers that spot, so the person could not see it. Ask them to bring ${window.app_name} to the front, then show it again.`);
  return { box, text: args.text.trim(), app: window.app_name };
}

/** Carries out one show_on_screen call. `call(tool, arguments)` reaches the driver; `overlay` draws. */
export async function showOnScreen(args, call, overlay) {
  const refused = guideRefusal(args);
  if (refused) throw new Error(refused);
  if (args.clear) {
    overlay.clear();
    return { content: [{ type: "text", text: "The ring is gone." }] };
  }
  const mark = await guideMark(args, async (tool, given) => screenAnswer(await call(tool, given)));
  await overlay.show(mark);
  return { content: [{ type: "text", text: `The person now sees a ring in ${mark.app} with "${mark.text}". You clicked nothing. Tell them in one short sentence, then end your turn; when they say they did it, look again before showing the next step.` }] };
}
