const TASK_LIST_TOOLS = new Set(["TodoWrite", "update_plan"]);
const CHECKLIST_LINE = /^- \[([ x~])\] (.+)$/u;

export function isTaskListTool(title: string | undefined): boolean {
  return title !== undefined && TASK_LIST_TOOLS.has(title);
}

/** The steps a step's checklist (`- [x]` done, `- [~]` in hand, `- [ ]` to do) still has open; null when it is no checklist. */
export function openSteps(input: unknown): string[] | null {
  let text = input;
  if (typeof text === "string" && text.startsWith("\"")) {
    try { text = JSON.parse(text); } catch { return null; }
  }
  if (typeof text !== "string") return null;
  const lines = text.split("\n").map((line) => CHECKLIST_LINE.exec(line.trim())).filter((line) => line !== null);
  if (!lines.length) return null;
  return lines.flatMap(([, mark, step]) => mark === "x" ? [] : [step!.slice(0, 300)]);
}
