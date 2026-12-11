// The agents catalog's vm_exec and vm_exec_status tools: commands on the bot's own Local VM or VPS desktop, through the
// internal vm-exec route, which runs them only on the computer this turn holds.
import type { Json } from "./agents-client.ts";
import type { ToolCallContext, ToolCallResult } from "./agents-call.ts";

export const VM_EXEC_TOOL = "vm_exec";
export const VM_EXEC_STATUS_TOOL = "vm_exec_status";
export const VM_EXEC_TOOL_NAMES: ReadonlySet<string> = new Set([VM_EXEC_TOOL, VM_EXEC_STATUS_TOOL]);
export const MAX_BACKGROUND_JOBS = 4;
export const BACKGROUND_MAX_SECONDS = 2 * 60 * 60;
export const STATUS_WAIT_MAX_SECONDS = 60;
export const PROCESS_ID_PATTERN = "^vm-[0-9a-f]{16}$";

export const VM_EXEC_TOOL_DEFINITIONS = [
  {
    name: VM_EXEC_TOOL,
    description:
      "Run a shell command in your own Local VM or VPS desktop (as the desktop user, in /home/cua/workspace); get its exit code, stdout and stderr. Use it for all command-line work there, never a terminal window read by screenshots. GUI programs you start show on its desktop. timeout_seconds: default 60, at most 300; longer: background.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        command: { type: "string", description: "The shell command to run, for example: python3 make_report.py && ls -l report.pdf" },
        timeout_seconds: { type: "integer", description: "How long it may run before it is stopped. Default 60." },
        as_root: { type: "boolean", description: "Run as root, inside this VM only, in /root: apt-get install and system changes." },
        background: { type: "boolean", description: `Answer at once with a process_id for vm_exec_status; runs up to timeout_seconds (default and most ${BACKGROUND_MAX_SECONDS}).` },
      },
      required: ["command"],
    },
  },
  {
    name: VM_EXEC_STATUS_TOOL,
    description: "Read or stop a vm_exec background job: state, exit code, end of output.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        process_id: { type: "string", pattern: PROCESS_ID_PATTERN },
        wait_seconds: { type: "integer", minimum: 0, maximum: STATUS_WAIT_MAX_SECONDS, description: "Wait up to this long for it to end." },
        stop: { type: "boolean", description: "Stop it and all it started." },
      },
      required: ["process_id"],
    },
  },
];

function outputLines(body: Json, lines: string[]): string[] {
  const stdout = String(body.stdout ?? ""), stderr = String(body.stderr ?? "");
  if (stdout) lines.push("--- stdout ---", stdout.replace(/\s+$/, ""));
  if (stderr) lines.push("--- stderr ---", stderr.replace(/\s+$/, ""));
  if (!stdout && !stderr && !body.timedOut) lines.push("(no output)");
  for (const extra of [body.outputCut, body.note]) if (typeof extra === "string" && extra) lines.push("--- note ---", extra);
  return lines;
}

function statusText(body: Json): ToolCallResult {
  const status = String(body.status ?? "");
  const head = status === "running" ? `process_id ${String(body.processId)}: still running`
    : body.timedOut ? `process_id ${String(body.processId)}: stopped at its time limit (exit code ${String(body.exitCode)})`
      : status === "stopped" ? `process_id ${String(body.processId)}: stopped${body.exitCode === null ? "" : ` (exit code ${String(body.exitCode)})`}`
        : status === "lost" ? `process_id ${String(body.processId)}: lost`
          : `process_id ${String(body.processId)}: finished with exit code ${String(body.exitCode)}`;
  const failed = status === "lost" || body.timedOut === true || (status === "finished" && body.exitCode !== 0);
  return { text: outputLines(body, [head]).join("\n"), ...(failed ? { isError: true } : {}) };
}

export async function callVmExecTool(name: string, args: Json, context: ToolCallContext): Promise<ToolCallResult> {
  const request = name === VM_EXEC_STATUS_TOOL
    ? { process_id: args.process_id, ...(typeof args.wait_seconds === "number" ? { wait_seconds: args.wait_seconds } : {}), ...(args.stop === true ? { stop: true } : {}) }
    : {
      command: args.command,
      ...(typeof args.timeout_seconds === "number" ? { timeout_seconds: args.timeout_seconds } : {}),
      ...(args.as_root === true ? { as_root: true } : {}),
      ...(args.background === true ? { background: true } : {}),
    };
  const { ok, body } = await context.client.apiResponse("/api/internal/vm-exec", { method: "POST", body: JSON.stringify(request) });
  if (!ok) return { text: String(body.error ?? (name === VM_EXEC_STATUS_TOOL ? "Could not read that job." : "Could not run that command.")), isError: true };
  if (name === VM_EXEC_STATUS_TOOL) return statusText(body);
  if (typeof body.processId === "string") {
    return { text: [`Started in the background: process_id ${body.processId} (stopped after ${String(body.timeoutSeconds)} seconds).`, String(body.note ?? "")].filter(Boolean).join("\n") };
  }
  const exitCode = Number(body.exitCode ?? 0);
  const lines = outputLines(body, [body.timedOut ? "The command was stopped: it ran past its time limit." : `exit code ${exitCode}`]);
  return { text: lines.join("\n"), ...(exitCode !== 0 || body.timedOut ? { isError: true } : {}) };
}
