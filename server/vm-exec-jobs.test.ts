import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ContainerExecRunner } from "./container-computer.ts";
import { createVmExecJobs, localVmExecChannel, parseStatus, type DesktopExecChannel, type JobStarted, type JobStatus } from "./vm-exec-jobs.ts";

const CONTAINER = "unelora-cua-test";
const channel = (exec: ContainerExecRunner, over: Partial<DesktopExecChannel> = {}): DesktopExecChannel =>
  ({ key: "local:shared", kind: "local", target: { containerName: CONTAINER }, runtime: "podman", exec, rootIsHostRoot: false, ...over });

/** Runs what follows the container name on this machine, with HOME in a fresh folder: the job scripts' real shell. */
const homes: string[] = [];
function localShell(): ContainerExecRunner {
  const home = mkdtempSync(join(tmpdir(), "vm-exec-jobs-"));
  homes.push(home);
  return (_runtime, args, { timeout }) => new Promise((resolve) => {
    const [command, ...rest] = args.slice(args.indexOf(CONTAINER) + 1);
    execFile(command!, rest, { cwd: home, timeout, env: { ...process.env, HOME: home }, encoding: "utf8" }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === "number" ? error.code : 1) : 0;
      resolve({ stdout, stderr, code });
    });
  });
}
afterEach(() => { for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true }); });

describe("vm_exec as root", () => {
  it("runs as root in /root only when asked, and as the desktop user otherwise", async () => {
    const exec = vi.fn<ContainerExecRunner>(async () => ({ stdout: "ok", stderr: "", code: 0 }));
    const jobs = createVmExecJobs();
    await jobs.call(channel(exec), { command: "apt-get install -y jq", as_root: true }, "bot-a");
    await jobs.call(channel(exec), { command: "whoami" }, "bot-a");
    const [asRoot, plain] = exec.mock.calls.map(([, args]) => args);
    expect(asRoot).toEqual(expect.arrayContaining(["-u", "root", "-w", "/root", "HOME=/root"]));
    expect(asRoot!.slice(-3)).toEqual(["sh", "-lc", "apt-get install -y jq"]);
    expect(plain).toEqual(expect.arrayContaining(["-u", "cua", "-w", "/home/cua/workspace", "HOME=/home/cua"]));
  });

  it("is refused, and runs nothing, where the desktop's root is this computer's root", async () => {
    const exec = vi.fn<ContainerExecRunner>();
    await expect(createVmExecJobs().call(channel(exec, { rootIsHostRoot: true }), { command: "id", as_root: true }, "bot-a"))
      .rejects.toMatchObject({ status: 409, message: expect.stringContaining("this computer's own root user") });
    await expect(createVmExecJobs().call(channel(exec, { rootIsHostRoot: true }), { command: "id", as_root: true, background: true }, "bot-a"))
      .rejects.toMatchObject({ status: 409 });
    expect(exec).not.toHaveBeenCalled();
  });

  it("knows which Local VMs share their root with the host", () => {
    const vm = { key: "shared", containerName: CONTAINER, workspaceDir: "/tmp/w", viewerPort: 1, label: "shared" };
    expect(localVmExecChannel(vm, "docker", "linux").rootIsHostRoot).toBe(true);
    expect(localVmExecChannel(vm, "docker", "darwin").rootIsHostRoot).toBe(false);
    expect(localVmExecChannel(vm, "container", "darwin").rootIsHostRoot).toBe(false);
  });
});

describe.runIf(process.platform === "linux")("vm_exec in the background, through a real shell", () => {
  it("starts at once, then reports the exit code and output", async () => {
    const jobs = createVmExecJobs();
    const desk = channel(localShell());
    const started = await jobs.call(desk, { command: "echo 'it'\"'\"'s here'; sleep 1; echo oops >&2; exit 3", background: true }, "bot-a") as JobStarted;
    expect(started).toMatchObject({ processId: expect.stringMatching(/^vm-[0-9a-f]{16}$/), status: "running", timeoutSeconds: 7200 });
    expect(jobs.running({ key: desk.key })).toBe(true);
    const done = await jobs.call(desk, { process_id: started.processId, wait_seconds: 10 }, "bot-a") as JobStatus;
    expect(done).toEqual({ processId: started.processId, status: "finished", exitCode: 3, stdout: "it's here\n", stderr: "oops\n" });
    expect(jobs.running({ key: desk.key })).toBe(false);
  }, 20_000);

  it("stops a job and everything it started", async () => {
    const jobs = createVmExecJobs();
    const desk = channel(localShell());
    const { processId } = await jobs.call(desk, { command: "echo begun; sleep 30 & sleep 30", background: true }, "bot-a") as JobStarted;
    expect(await jobs.call(desk, { process_id: processId }, "bot-a")).toMatchObject({ status: "running", exitCode: null });
    const stopped = await jobs.call(desk, { process_id: processId, stop: true }, "bot-a") as JobStatus;
    expect(stopped).toMatchObject({ status: "stopped", stdout: "begun\n" });
    expect(stopped.exitCode).not.toBeNull();
  }, 20_000);

  it("ends a job at its own time limit", async () => {
    const jobs = createVmExecJobs();
    const desk = channel(localShell());
    const { processId } = await jobs.call(desk, { command: "sleep 30", background: true, timeout_seconds: 1 }, "bot-a") as JobStarted;
    expect(await jobs.call(desk, { process_id: processId, wait_seconds: 10 }, "bot-a")).toMatchObject({ status: "finished", exitCode: 124, timedOut: true });
  }, 20_000);

  it("returns only the end of a long output", async () => {
    const jobs = createVmExecJobs();
    const desk = channel(localShell());
    const { processId } = await jobs.call(desk, { command: "head -c 50000 /dev/zero | tr '\\0' a; echo END", background: true }, "bot-a") as JobStarted;
    const done = await jobs.call(desk, { process_id: processId, wait_seconds: 10 }, "bot-a") as JobStatus;
    expect(done.stdout.length).toBe(6_000);
    expect(done.stdout.endsWith("aEND\n")).toBe(true);
    expect(done.outputCut).toContain("Only the end of the output is shown");
  }, 20_000);
});

describe("background job records", () => {
  const fake = () => vi.fn<ContainerExecRunner>(async (_runtime, args) => {
    const script = args.at(-1)!;
    return script.includes("setsid") ? { stdout: "started\n", stderr: "", code: 0 } : { stdout: "running \n0 0\n\n\n", stderr: "", code: 0 };
  });

  it("answers a job only to the bot that started it, on the computer it started on", async () => {
    let n = 0;
    const jobs = createVmExecJobs({ newId: () => `vm-${String(++n).padStart(16, "0")}` });
    const exec = fake();
    const { processId } = await jobs.call(channel(exec), { command: "make", background: true }, "bot-a") as JobStarted;
    await expect(jobs.call(channel(exec), { process_id: processId }, "bot-b")).rejects.toMatchObject({ status: 404 });
    await expect(jobs.call(channel(exec, { key: "local:bot:other" }), { process_id: processId }, "bot-a")).rejects.toMatchObject({ status: 404 });
    await expect(jobs.call(channel(exec), { process_id: "vm-../../etc" }, "bot-a")).rejects.toMatchObject({ status: 404 });
    await expect(jobs.call(channel(exec), { process_id: processId }, "bot-a")).resolves.toMatchObject({ status: "running" });
  });

  it("runs at most four at a time on one computer, counting only those still running", async () => {
    let n = 0;
    const jobs = createVmExecJobs({ newId: () => `vm-${String(++n).padStart(16, "0")}` });
    const exec = fake();
    for (let i = 0; i < 4; i += 1) await jobs.call(channel(exec), { command: `job ${i}`, background: true }, "bot-a");
    await expect(jobs.call(channel(exec), { command: "job 5", background: true }, "bot-b")).rejects.toMatchObject({ status: 429 });
    await expect(jobs.call(channel(exec, { key: "vps:host/desk", kind: "vps" }), { command: "elsewhere", background: true }, "bot-a")).resolves.toMatchObject({ status: "running" });
    exec.mockImplementation(async (_runtime, args) => args.at(-1)!.includes("setsid")
      ? { stdout: "started\n", stderr: "", code: 0 }
      : { stdout: "finished 0\n0 0\n\n\n", stderr: "", code: 0 });
    await expect(jobs.call(channel(exec), { command: "job 5", background: true }, "bot-b")).resolves.toMatchObject({ status: "running" });
  });

  it("keeps a background command within one exec's length", async () => {
    await expect(createVmExecJobs().call(channel(fake()), { command: "'".repeat(6_000), background: true }, "bot-a"))
      .rejects.toMatchObject({ status: 400, message: expect.stringContaining("script file") });
  });

  it("reads a job the computer no longer has as lost", () => {
    expect(parseStatus("vm-1", "missing\n")).toMatchObject({ status: "lost", exitCode: null });
    expect(() => parseStatus("vm-1", "garbage\n")).toThrow("unreadable");
  });
});
