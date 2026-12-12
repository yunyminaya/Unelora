import { containerExec, type ContainerExecResult, type ContainerExecRunner } from "./container-computer.ts";
import { defaultRunner, VpsHostUnreachableError, type VpsCommandRunner } from "./vps-command.ts";
import { vpsDockerArgs } from "./vps-computer.ts";
import type { DesktopExecChannel } from "./vm-exec-jobs.ts";

export interface VpsExecTarget {
  sshAlias: string;
  container: string;
}

function vpsExecRunner(target: VpsExecTarget, runner: VpsCommandRunner): ContainerExecRunner {
  return async (_runtime, args, { timeout }) => {
    try {
      return { ...(await runner(vpsDockerArgs(target.sshAlias, args), { timeoutMs: timeout })), code: 0 };
    } catch (error) {
      const failure = error as { exitCode?: unknown; stdout?: string; stderr?: string };
      if (!(error instanceof VpsHostUnreachableError) && typeof failure.exitCode === "number") {
        return { stdout: failure.stdout ?? "", stderr: failure.stderr ?? "", code: failure.exitCode };
      }
      throw Object.assign(new Error(error instanceof Error ? error.message : String(error)), { status: 502 });
    }
  };
}

/** Security: a VPS desktop is used only with no host folder mounted, so its root reaches none of the VPS host's files. */
export function vpsExecChannel(target: VpsExecTarget, runner: VpsCommandRunner = defaultRunner): DesktopExecChannel {
  return { key: `vps:${target.sshAlias}/${target.container}`, kind: "vps", target: { containerName: target.container }, runtime: "docker", exec: vpsExecRunner(target, runner), rootIsHostRoot: false };
}

/** vm_exec on a Self-hosted VPS desktop: the Local VM's exec, sent over the desktop's own Docker-over-SSH connection. */
export function vpsContainerExec(
  target: VpsExecTarget,
  command: string,
  options: { timeoutSeconds?: number; runner?: VpsCommandRunner; asRoot?: boolean } = {},
): Promise<ContainerExecResult> {
  const channel = vpsExecChannel(target, options.runner);
  return containerExec(channel.target, command, { runtime: "docker", timeoutSeconds: options.timeoutSeconds, asRoot: options.asRoot, exec: channel.exec });
}
