/** The reviewed local reads of the built-in agents MCP. Names, prefixes or third-party annotations alone must never grant
 * read access; session recall keeps its own-bot scope. */
export const READ_ONLY_AGENT_TOOL_NAMES: ReadonlySet<string> = new Set([
  "list_bots",
  "list_team_setup",
  "list_models",
  "list_shared_computers",
  "list_rooms",
  "list_threads",
  "assignment_status",
  "session_search",
  "tool_result_read",
  "trigger_info",
  "list_waits",
  "skills_list",
  "list_unread_notifications",
  "usage_limits",
  "what_changed",
  "board_list",
]);

/** What only looks at the bot's own browser as it stands. Tabs is left out: the same tool opens and closes them. */
const READ_ONLY_BROWSER_TOOL_NAMES: ReadonlySet<string> = new Set([
  "agent_browser_status", "agent_browser_snapshot", "agent_browser_read", "agent_browser_screenshot",
]);

/** Whether an MCP call only looks, on one of Unelora's own servers. Their names are reserved (shared/mcp-name.ts), so
 * no server a person adds can pass for one. */
export function onlyLooks(call: { server: string; tool: string } | null): boolean {
  if (call?.server === "agents") return READ_ONLY_AGENT_TOOL_NAMES.has(call.tool);
  return call?.server === "browser" && READ_ONLY_BROWSER_TOOL_NAMES.has(call.tool);
}

export const READ_ONLY_ANNOTATIONS = Object.freeze({
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const);

export function isReadOnlyAgentTool(name: string): boolean {
  return READ_ONLY_AGENT_TOOL_NAMES.has(name);
}

export function agentToolAnnotations(name: string): typeof READ_ONLY_ANNOTATIONS | undefined {
  return isReadOnlyAgentTool(name) ? READ_ONLY_ANNOTATIONS : undefined;
}
