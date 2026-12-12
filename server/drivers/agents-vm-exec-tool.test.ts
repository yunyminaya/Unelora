import { describe, expect, it, vi } from "vitest";
import type { ToolCallContext } from "./agents-call.ts";
import { callVmExecTool } from "./agents-vm-exec-tool.ts";

function withAnswer(ok: boolean, body: Record<string, unknown>) {
  const apiResponse = vi.fn(async () => ({ ok, status: ok ? 200 : 409, body }));
  const context = { botId: "bot-a", threadId: "thread-a", externalRuntime: false, sharedComputers: false, client: { api: async () => ({}), apiResponse } } as ToolCallContext;
  return { apiResponse, context };
}
const sent = (apiResponse: ReturnType<typeof vi.fn>) => JSON.parse(String((apiResponse.mock.calls[0] as unknown as [string, { body: string }])[1].body));

describe("vm_exec and vm_exec_status", () => {
  it("passes as_root and background on, and answers a background start with its process_id", async () => {
    const { apiResponse, context } = withAnswer(true, { processId: "vm-0123456789abcdef", status: "running", timeoutSeconds: 7200, note: "It keeps running." });
    const result = await callVmExecTool("vm_exec", { command: "apt-get install -y ffmpeg", as_root: true, background: true }, context);
    expect(sent(apiResponse)).toEqual({ command: "apt-get install -y ffmpeg", as_root: true, background: true });
    expect(result).toEqual({ text: "Started in the background: process_id vm-0123456789abcdef (stopped after 7200 seconds).\nIt keeps running." });
  });

  it("asks for a job's status, or to stop it, and marks a failed or lost job as an error", async () => {
    const finished = withAnswer(true, { processId: "vm-0123456789abcdef", status: "finished", exitCode: 2, stdout: "built\n", stderr: "warning\n" });
    expect(await callVmExecTool("vm_exec_status", { process_id: "vm-0123456789abcdef", wait_seconds: 30 }, finished.context)).toEqual({
      text: "process_id vm-0123456789abcdef: finished with exit code 2\n--- stdout ---\nbuilt\n--- stderr ---\nwarning", isError: true,
    });
    expect(sent(finished.apiResponse)).toEqual({ process_id: "vm-0123456789abcdef", wait_seconds: 30 });

    const stopped = withAnswer(true, { processId: "vm-0123456789abcdef", status: "stopped", exitCode: 143, stdout: "", stderr: "" });
    expect(await callVmExecTool("vm_exec_status", { process_id: "vm-0123456789abcdef", stop: true }, stopped.context)).toEqual({ text: "process_id vm-0123456789abcdef: stopped (exit code 143)\n(no output)" });
    expect(sent(stopped.apiResponse)).toEqual({ process_id: "vm-0123456789abcdef", stop: true });

    const running = withAnswer(true, { processId: "vm-0123456789abcdef", status: "running", exitCode: null, stdout: "50%", stderr: "", note: "Call again." });
    expect(await callVmExecTool("vm_exec_status", { process_id: "vm-0123456789abcdef" }, running.context)).toEqual({ text: "process_id vm-0123456789abcdef: still running\n--- stdout ---\n50%\n--- note ---\nCall again." });

    const lost = withAnswer(true, { processId: "vm-0123456789abcdef", status: "lost", exitCode: null, stdout: "", stderr: "", note: "Lost." });
    expect(await callVmExecTool("vm_exec_status", { process_id: "vm-0123456789abcdef" }, lost.context)).toMatchObject({ isError: true });
  });

  it("passes the route's refusal on as the tool's error", async () => {
    const { context } = withAnswer(false, { error: "as_root is not available on this Local VM" });
    expect(await callVmExecTool("vm_exec", { command: "id", as_root: true }, context)).toEqual({ text: "as_root is not available on this Local VM", isError: true });
  });
});
