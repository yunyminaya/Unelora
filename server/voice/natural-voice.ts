// Kyutai Pocket TTS (code MIT, weights CC BY 4.0: https://github.com/kyutai-labs/pocket-tts)
// runs on the CPU of this computer, so every installation speaks with a natural
// voice without a provider key. It is a Python program: uv installs it, with its
// own Python, under the data folder the first time a call asks for a voice.
import { spawn, type ChildProcess } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";

export type VoiceLanguage = "es" | "en";

export const POCKET_TTS_VERSION = "4.0.1";
const MODEL: Record<VoiceLanguage, string> = { es: "spanish", en: "english" };
const IDLE_MS = 15 * 60_000;
const START_TIMEOUT_MS = 10 * 60_000;

export type NaturalVoiceState = "off" | "installing" | "starting" | "ready" | "failed";

interface Engine { child?: ChildProcess; port: number; up: boolean; ready: Promise<void>; lastUsed: number }

export interface NaturalVoiceOptions {
  dataDir: string;
  platform?: NodeJS.Platform;
  log?: (line: string) => void;
  /** Unload a voice after this long unused. Default 15 minutes. */
  idleMs?: number;
  /** Voices never unloaded. Each loaded voice holds about 700 MB, so a small server keeps one. */
  keep?: VoiceLanguage[];
  /** Reload a voice once it has been quiet a minute and holds more than this much memory. Pocket TTS 4.0.1 grows with use (935 MB → 2.2 GB in a few hours on the .83). Default 1600 MB. */
  maxRssMb?: number;
}

/** Resident memory of a Linux process in MB, or null elsewhere. */
function rssMb(pid: number | undefined): number | null {
  if (!pid) return null;
  try {
    const kb = /VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1];
    return kb ? Number(kb) / 1024 : null;
  } catch { return null; }
}

/** Linux torch from PyPI is the CUDA build (gigabytes); the CPU wheels are what a server without a GPU needs. */
export function installArgs(platform: NodeJS.Platform): string[] {
  const args = ["tool", "install", "--force", `pocket-tts==${POCKET_TTS_VERSION}`];
  if (platform === "linux" || platform === "win32") {
    args.push("--index", "https://download.pytorch.org/whl/cpu", "--index-strategy", "unsafe-best-match");
  }
  return args;
}

export class NaturalVoice {
  private readonly root: string;
  private readonly platform: NodeJS.Platform;
  private readonly log: (line: string) => void;
  private install: Promise<void> | null = null;
  private failure: string | null = null;
  private readonly engines = new Map<VoiceLanguage, Engine>();
  private readonly sweeper: NodeJS.Timeout;
  private readonly idleMs: number;
  private readonly keep: ReadonlySet<VoiceLanguage>;
  private readonly maxRssMb: number;
  /** One voice loads at a time: two at once on a small CPU both miss their start deadline. */
  private starting: Promise<unknown> = Promise.resolve();

  constructor(options: NaturalVoiceOptions) {
    this.root = join(options.dataDir, "tools", "pocket-tts");
    this.platform = options.platform ?? process.platform;
    this.log = options.log ?? ((line) => console.log(`[voice] ${line}`));
    this.idleMs = options.idleMs ?? IDLE_MS;
    this.keep = new Set(options.keep ?? []);
    this.maxRssMb = options.maxRssMb ?? 1600;
    this.sweeper = setInterval(() => this.sweepIdle(), 60_000);
    this.sweeper.unref();
  }

  private get exe(): string { return this.platform === "win32" ? ".exe" : ""; }
  private get uv(): string { return join(this.root, "uv", `uv${this.exe}`); }
  private get binary(): string { return join(this.root, "bin", `pocket-tts${this.exe}`); }

  private env(): NodeJS.ProcessEnv {
    return {
      ...process.env,
      UV_TOOL_DIR: join(this.root, "tools"),
      UV_TOOL_BIN_DIR: join(this.root, "bin"),
      UV_PYTHON_INSTALL_DIR: join(this.root, "python"),
      UV_CACHE_DIR: join(this.root, "cache"),
      HF_HOME: join(this.root, "hf"),
      UV_INSTALL_DIR: join(this.root, "uv"),
      UV_NO_MODIFY_PATH: "1",
    };
  }

  state(language: VoiceLanguage): NaturalVoiceState {
    if (this.failure) return "failed";
    const engine = this.engines.get(language);
    if (engine) return engine.up ? "ready" : "starting";
    if (this.install) return "installing";
    return existsSync(this.binary) ? "starting" : "off";
  }

  /** Start installing and loading the voice in the background; a call warms it as it begins. */
  warm(language: VoiceLanguage): void {
    void this.engine(language).catch(() => {});
  }

  /** The WAV stream for `text`, or null while the voice is still being prepared (the client speaks with its own voice meanwhile). */
  async speak(text: string, language: VoiceLanguage, signal?: AbortSignal): Promise<Response | null> {
    if (this.state(language) !== "ready") {
      this.warm(language);
      return null;
    }
    const engine = await this.engine(language);
    engine.lastUsed = Date.now();
    const form = new FormData();
    form.set("text", text);
    return fetch(`http://127.0.0.1:${engine.port}/tts`, { method: "POST", body: form, ...(signal ? { signal } : {}) });
  }

  private async ensureInstalled(): Promise<void> {
    if (existsSync(this.binary)) return;
    this.install ??= this.runInstall().finally(() => { this.install = null; });
    return this.install;
  }

  private async runInstall(): Promise<void> {
    mkdirSync(this.root, { recursive: true });
    const logFile = createWriteStream(join(this.root, "install.log"), { flags: "a" });
    try {
      if (!existsSync(this.uv)) {
        this.log("installing uv");
        if (this.platform === "win32") {
          await this.run("powershell", ["-ExecutionPolicy", "ByPass", "-c", "irm https://astral.sh/uv/install.ps1 | iex"], logFile);
        } else {
          await this.run("sh", ["-c", "curl -LsSf https://astral.sh/uv/install.sh | sh"], logFile);
        }
      }
      this.log(`installing pocket-tts ${POCKET_TTS_VERSION}`);
      await this.run(this.uv, installArgs(this.platform), logFile);
      this.failure = null;
    } catch (error) {
      this.failure = error instanceof Error ? error.message : String(error);
      this.log(`install failed: ${this.failure}`);
      throw error;
    } finally {
      logFile.end();
    }
  }

  private run(command: string, args: string[], logFile: NodeJS.WritableStream): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = spawn(command, args, { env: this.env(), stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
      child.stdout?.pipe(logFile, { end: false });
      child.stderr?.pipe(logFile, { end: false });
      child.on("error", reject);
      child.on("exit", (code) => code === 0 ? resolve() : reject(new Error(`${command} exited with ${code}`)));
    });
  }

  private async engine(language: VoiceLanguage): Promise<Engine> {
    const existing = this.engines.get(language);
    if (existing) { await existing.ready; return existing; }
    const placeholder: Engine = { port: 0, up: false, lastUsed: Date.now(), ready: Promise.resolve() };
    this.engines.set(language, placeholder);
    const turn = this.starting;
    placeholder.ready = (async () => {
      await turn.catch(() => {});
      await this.ensureInstalled();
      const port = await freePort();
      this.log(`starting ${MODEL[language]} voice on 127.0.0.1:${port}`);
      // No --quantize: torch.ao int8 ran slower than float on an x86 server CPU (pocket-tts 4.0.1).
      const child = spawn(this.binary, ["serve", "--host", "127.0.0.1", "--port", String(port), "--language", MODEL[language]], {
        env: this.env(), stdio: ["ignore", "ignore", "pipe"], windowsHide: true,
      });
      child.stderr?.pipe(createWriteStream(join(this.root, `${language}.log`), { flags: "a" }));
      placeholder.child = child;
      placeholder.port = port;
      child.on("exit", (code) => {
        if (this.engines.get(language) === placeholder) this.engines.delete(language);
        this.log(`${MODEL[language]} voice stopped (${code ?? "signal"})`);
      });
      await waitHealthy(port, child);
      await warmUp(port, language);
      placeholder.up = true;
      this.log(`${MODEL[language]} voice ready`);
    })();
    this.starting = placeholder.ready;
    placeholder.ready.catch((error: unknown) => {
      if (this.engines.get(language) === placeholder) this.engines.delete(language);
      placeholder.child?.kill();
      this.log(`${MODEL[language]} voice failed: ${error instanceof Error ? error.message : String(error)}`);
    });
    await placeholder.ready;
    return placeholder;
  }

  private sweepIdle(): void {
    const now = Date.now();
    for (const [language, engine] of this.engines) {
      if (!engine.up) continue;
      const idle = now - engine.lastUsed;
      const bloated = idle > 60_000 && (rssMb(engine.child?.pid) ?? 0) > this.maxRssMb;
      if (bloated || (!this.keep.has(language) && idle > this.idleMs)) {
        this.engines.delete(language);
        if (bloated) {
          this.log(`${MODEL[language]} voice reloaded: it had grown past ${this.maxRssMb} MB`);
          // Two voices at once do not fit a small server: load the fresh one only after the old one has gone.
          if (this.keep.has(language)) engine.child?.once("exit", () => this.warm(language));
        }
        engine.child?.kill();
      }
    }
  }

  stop(): void {
    clearInterval(this.sweeper);
    for (const engine of this.engines.values()) engine.child?.kill();
    this.engines.clear();
  }
}

/** The first sentence a fresh voice speaks takes many times longer than the next ones; say one nobody hears. */
async function warmUp(port: number, language: VoiceLanguage): Promise<void> {
  const form = new FormData();
  form.set("text", language === "es" ? "Hola, ¿cómo estás?" : "Hi, how are you?");
  const response = await fetch(`http://127.0.0.1:${port}/tts`, { method: "POST", body: form, signal: AbortSignal.timeout(START_TIMEOUT_MS) });
  await response.arrayBuffer();
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function waitHealthy(port: number, child: ChildProcess): Promise<void> {
  const deadline = Date.now() + START_TIMEOUT_MS;
  let exited = false;
  child.once("exit", () => { exited = true; });
  while (Date.now() < deadline) {
    if (exited) throw new Error("the voice program exited while starting");
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2_000) });
      if (response.ok) return;
    } catch { /* not listening yet */ }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  throw new Error("the voice program did not start in time");
}
