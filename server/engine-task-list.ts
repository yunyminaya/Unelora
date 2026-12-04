export const CODEX_PLAN_TOOL = "update_plan";
const TASK_LIST_TOOLS = new Set(["TodoWrite", CODEX_PLAN_TOOL]);
const OPEN = new Set(["pending", "in_progress", "inProgress", "in-progress"]);

export function isTaskListTool(title: string | undefined): boolean {
  return title !== undefined && TASK_LIST_TOOLS.has(title);
}

export function openSteps(input: unknown): string[] | null {
  let parsed = input;
  if (typeof input === "string") {
    try { parsed = JSON.parse(input); } catch { return null; }
  }
  const record = parsed as { todos?: unknown; plan?: unknown } | null;
  const items = Array.isArray(record?.todos) ? record.todos : Array.isArray(record?.plan) ? record.plan : null;
  if (!items) return null;
  return items.flatMap((item: { content?: unknown; step?: unknown; status?: unknown }) => {
    const text = typeof item?.content === "string" ? item.content : typeof item?.step === "string" ? item.step : "";
    return text.trim() && typeof item?.status === "string" && OPEN.has(item.status) ? [text.trim().slice(0, 300)] : [];
  });
}
