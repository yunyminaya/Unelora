// vm_exec on a Local VM or Self-hosted VPS desktop: a command as root, and commands that run in the background.
import { randomBytes } from "node:crypto";
import { containerExec, type ContainerExecResult, type ContainerExecRunner, type LocalVmTarget, type Runtime } from "./container-computer.ts";
import { currentHostUser, desktopRootIsHostRoot } from "./container-isolation.ts";
import { BACKGROUND_MAX_SECONDS, MAX_BACKGROUND_JOBS, PROCESS_ID_PATTERN, STATUS_WAIT_MAX_SECONDS } from "./drivers/agents-vm-exec-tool.ts";

const PROCESS_ID = new RegExp(PROCESS_ID_PATTERN);
const STDOUT_TAIL_BYTES = 6_000;
const STDERR_TAIL_BYTES = 3_000;
const COMMAND_MAX = 20_000;
const KEEP_FINISHED_MS = 24 * 60 * 60_000;
const KEEP_RECORDS = 256;

/** One desktop a vm_exec call runs on, and how to reach it. */
export interface DesktopExecChannel {
  /** Names the desktop: a job is read or stopped only through the desktop it started on. */
  key: string;
  kind: "local" | "vps";
  target: Pick<LocalVmTarget, "containerName">;
  runtime: Runtime;
  exec?: ContainerExecRunner;
  /** Security: the desktop's root is the host's root and it holds a host folder, so a root command could leave a set-uid
   * root file on the host. as_root is refused there. */
  rootIsHostRoot: boolean;
}

export const localVmJobKey = (vm: Pick<LocalVmTarget, "key">) => `local:${vm.key}`;

export function localVmExecChannel(vm: LocalVmTarget, runtime: Runtime, platform: NodeJS.Platform = process.platform): DesktopExecChannel {
  return { key: localVmJobKey(vm), kind: "local", target: vm, runtime, rootIsHostRoot: desktopRootIsHostRoot(runtime, platform, currentHostUser(platform)) };
}

export interface JobStatus {
  processId: string;
  status: "running" | "finished" | "stopped" | "lost";
  exitCode: number | null;
  timedOut?: true;
  stdout: string;
  stderr: string;
  outputCut?: string;
  note?: string;
}

export interface JobStarted {
  processId: string;
  status: "running";
  timeoutSeconds: number;
  note: string;
}

interface Job { key: string; kind: "local" | "vps"; owner: string; asRoot: boolean; startedAt: number; done: boolean }

const ROOT_IS_HOST_ROOT = "as_root is not available on this Local VM: its root user is this computer's own root user, and the VM holds a folder of this computer. Run the command without as_root.";
const UNKNOWN_JOB = "You have no background job with that process_id on this computer. The app may have restarted since; look at the files the command writes to see how far it got.";
const TOO_MANY = `This computer already runs ${MAX_BACKGROUND_JOBS} background jobs. Wait for one with vm_exec_status, or stop one with vm_exec_status and stop: true, before starting another.`;
const TOO_LONG = "That command is too long to start in the background. Write it to a script file with vm_exec first, then start the script in the background.";
const RUNNING = "It keeps running after this call, but its end does not resume this turn. If its result is needed for this task, call vm_exec_status with wait_seconds until it finishes, then check its exit code and output. If you cannot finish checking in this turn, report it as unfinished with the process_id; do not start another copy blindly.";
const LOST = "The computer restarted or lost track of this job, so its exit code is unknown. Look at the files it writes to see how far it got.";
const CUT = "Only the end of the output is shown. Write long output to a file and read the part you need with vm_exec.";

const fail = (message: string, status: number) => Object.assign(new Error(message), { status });
const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;
const jobDir = (id: string) => `"$HOME/.unelora-jobs/${id}"`;

/** The job runs in its own session, so it outlives this exec. `timeout` puts the command in a process group of its own, whose id is `pid`. */
const JOB = `echo $$ >"$2/wrapper"; timeout -k 10 "$3" sh -lc "$1" >"$2/stdout" 2>"$2/stderr" </dev/null & echo $! >"$2/pid.part"; mv "$2/pid.part" "$2/pid"; wait $!; echo $? >"$2/exit.part"; mv "$2/exit.part" "$2/exit"`;

export function startScript(id: string, command: string, seconds: number): string {
  return [
    `base="$HOME/.unelora-jobs"; dir=${jobDir(id)}`,
    `mkdir -p "$base" && chmod 700 "$base" && mkdir "$dir" || exit 97`,
    `find "$base" -mindepth 1 -maxdepth 1 -type d -mmin +1440 -exec test -e {}/exit \\; -exec rm -rf {} + 2>/dev/null`,
    `setsid sh -c '${JOB}' unelora-job ${quote(command)} "$dir" ${seconds} </dev/null >/dev/null 2>&1 &`,
    `i=0; while [ ! -s "$dir/pid" ] && [ $i -lt 50 ]; do sleep 0.1; i=$((i+1)); done`,
    `[ -s "$dir/pid" ] && echo started`,
  ].join("\n");
}

export function statusScript(id: string, waitSeconds: number, stop = false): string {
  return [
    `dir=${jobDir(id)}`,
    `[ -d "$dir" ] || { echo missing; exit 0; }`,
    `alive() { kill -0 "$(cat "$dir/wrapper" 2>/dev/null)" 2>/dev/null; }`,
    ...(stop ? [
      `if [ ! -f "$dir/exit" ]; then : >"$dir/stopped"; p=$(cat "$dir/pid" 2>/dev/null)`,
      `  if [ -n "$p" ]; then kill -TERM "-$p" 2>/dev/null || kill -TERM "$p" 2>/dev/null`,
      `    i=0; while [ $i -lt 10 ] && [ ! -f "$dir/exit" ]; do sleep 0.5; i=$((i+1)); done`,
      `    [ -f "$dir/exit" ] || kill -KILL "-$p" 2>/dev/null; fi; fi`,
    ] : []),
    `w=${waitSeconds}; while [ "$w" -gt 0 ] && [ ! -f "$dir/exit" ] && alive; do sleep 1; w=$((w-1)); done`,
    `if [ -f "$dir/exit" ]; then s=finished; elif alive; then s=running; else s=lost; fi`,
    `[ "$s" != running ] && [ -f "$dir/stopped" ] && s=stopped`,
    `echo "$s $(cat "$dir/exit" 2>/dev/null)"`,
    `echo "$(wc -c 2>/dev/null <"$dir/stdout" || echo 0) $(wc -c 2>/dev/null <"$dir/stderr" || echo 0)"`,
    `tail -c ${STDOUT_TAIL_BYTES} "$dir/stdout" 2>/dev/null | base64 -w0; echo`,
    `tail -c ${STDERR_TAIL_BYTES} "$dir/stderr" 2>/dev/null | base64 -w0; echo`,
  ].join("\n");
}

/** A tail cut mid-character starts with replacement characters; they are dropped rather than shown. */
function decodeTail(base64: string | undefined, cut: boolean): string {
  const text = Buffer.from(base64 ?? "", "base64").toString("utf8");
  return cut ? text.replace(/^�+/u, "") : text;
}

export function parseStatus(processId: string, stdout: string): JobStatus {
  const [head = "", sizes = "", out, err] = stdout.split("\n");
  const [state, code] = head.trim().split(/\s+/);
  if (state === "missing") return { processId, status: "lost", exitCode: null, stdout: "", stderr: "", note: LOST };
  if (state !== "running" && state !== "finished" && state !== "stopped" && state !== "lost") {
    throw fail("The computer gave an unreadable answer about this job. Call vm_exec_status again.", 502);
  }
  const [outBytes = 0, errBytes = 0] = sizes.trim().split(/\s+/).map(Number);
  const outCut = outBytes > STDOUT_TAIL_BYTES, errCut = errBytes > STDERR_TAIL_BYTES;
  const exitCode = state === "running" || code === undefined || !/^\d+$/.test(code) ? null : Number(code);
  return {
    processId, status: state, exitCode,
    ...(state === "finished" && (exitCode === 124 || exitCode === 137) ? { timedOut: true as const } : {}),
    stdout: decodeTail(out, outCut), stderr: decodeTail(err, errCut),
    ...(outCut || errCut ? { outputCut: CUT } : {}),
    ...(state === "running" ? { note: RUNNING } : state === "lost" ? { note: LOST } : {}),
  };
}

function seconds(value: unknown, fallback: number, max: number, min: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value)) throw fail("seconds must be a finite number", 400);
  return Math.min(Math.max(Math.floor(value), min), max);
}

/** vm_exec's background jobs, remembered in memory by the computer and the bot that started each one. */
export function createVmExecJobs(options: { newId?: () => string; now?: () => number } = {}) {
  const newId = options.newId ?? (() => `vm-${randomBytes(8).toString("hex")}`);
  const now = options.now ?? Date.now;
  const jobs = new Map<string, Job>();
  const live = (job: Job) => !job.done && now() - job.startedAt < (BACKGROUND_MAX_SECONDS + 60) * 1_000;

  function prune(): void {
    for (const [id, job] of jobs) if (!live(job) && now() - job.startedAt > KEEP_FINISHED_MS) jobs.delete(id);
    for (const [id, job] of jobs) if (jobs.size > KEEP_RECORDS && !live(job)) jobs.delete(id);
  }

  async function read(channel: DesktopExecChannel, id: string, job: Job, waitSeconds: number, stop: boolean): Promise<JobStatus> {
    const result = await containerExec(channel.target, statusScript(id, waitSeconds, stop), {
      runtime: channel.runtime, exec: channel.exec, asRoot: job.asRoot, timeoutSeconds: waitSeconds + (stop ? 30 : 20),
    });
    if (result.exitCode !== 0) throw fail(`Could not read the job's status: ${(result.stderr || result.stdout).trim() || `exit code ${result.exitCode}`}`, 502);
    const status = parseStatus(id, result.stdout);
    if (status.status !== "running") job.done = true;
    return status;
  }

  async function start(channel: DesktopExecChannel, command: string, timeout: unknown, asRoot: boolean, owner: string): Promise<JobStarted> {
    if (!command.trim()) throw fail("command is required", 400);
    if (command.length > COMMAND_MAX) throw fail("command is too long", 400);
    const limit = seconds(timeout, BACKGROUND_MAX_SECONDS, BACKGROUND_MAX_SECONDS, 1);
    const id = newId();
    const script = startScript(id, command, limit);
    if (script.length > COMMAND_MAX) throw fail(TOO_LONG, 400);
    prune();
    const running = () => [...jobs.entries()].filter(([, job]) => job.key === channel.key && live(job));
    if (running().length >= MAX_BACKGROUND_JOBS) {
      for (const [other, job] of running()) await read(channel, other, job, 0, false).catch(() => undefined);
      if (running().length >= MAX_BACKGROUND_JOBS) throw fail(TOO_MANY, 429);
    }
    const result = await containerExec(channel.target, script, { runtime: channel.runtime, exec: channel.exec, asRoot, timeoutSeconds: 30 });
    if (result.exitCode !== 0 || !/^started$/m.test(result.stdout)) {
      const detail = (result.stderr || result.stdout).trim();
      throw fail(`The computer did not confirm the background job started${detail ? `: ${detail}` : ""}. It may have started; check before starting it again.`, 502);
    }
    jobs.set(id, { key: channel.key, kind: channel.kind, owner, asRoot, startedAt: now(), done: false });
    return { processId: id, status: "running", timeoutSeconds: limit, note: RUNNING };
  }

  return {
    /** One vm_exec or vm_exec_status call, as the internal route receives it. */
    async call(channel: DesktopExecChannel, body: Record<string, unknown>, owner: string): Promise<ContainerExecResult | JobStarted | JobStatus> {
      if (body.process_id !== undefined) {
        const id = typeof body.process_id === "string" ? body.process_id : "";
        const job = PROCESS_ID.test(id) ? jobs.get(id) : undefined;
        if (!job || job.owner !== owner || job.key !== channel.key) throw fail(UNKNOWN_JOB, 404);
        return read(channel, id, job, body.stop === true ? 2 : seconds(body.wait_seconds, 0, STATUS_WAIT_MAX_SECONDS, 0), body.stop === true);
      }
      const command = typeof body.command === "string" ? body.command : "";
      const asRoot = body.as_root === true;
      if (asRoot && channel.rootIsHostRoot) throw fail(ROOT_IS_HOST_ROOT, 409);
      if (body.background === true) return start(channel, command, body.timeout_seconds, asRoot, owner);
      return containerExec(channel.target, command, {
        runtime: channel.runtime, exec: channel.exec, asRoot,
        timeoutSeconds: typeof body.timeout_seconds === "number" ? body.timeout_seconds : undefined,
      });
    },
    /** Whether a job that may still run keeps a desktop awake: its own time limit bounds how long. */
    running(where: { key?: string; kind?: "local" | "vps"; owner?: string }): boolean {
      return [...jobs.values()].some((job) => live(job) && (where.key === undefined || job.key === where.key)
        && (where.kind === undefined || job.kind === where.kind) && (where.owner === undefined || job.owner === where.owner));
    },
  };
}

export const vmExecJobs = createVmExecJobs();
