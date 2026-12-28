import { openApps } from "./app-names.mjs";

const AUDIO = `Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioEndpointVolume { void a(); void b(); void c(); void d(); void SetMasterVolumeLevelScalar(float level, IntPtr context); void e(); void GetMasterVolumeLevelScalar(out float level); void f(); void g(); void h(); void i(); void SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, IntPtr context); }
[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice { void Activate(ref Guid id, int context, IntPtr parameters, out IAudioEndpointVolume volume); }
[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator { void a(); void GetDefaultAudioEndpoint(int flow, int role, out IMMDevice device); }
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class DeviceEnumerator { }
public static class Sound {
  static IAudioEndpointVolume Output() { IMMDevice device; IAudioEndpointVolume volume; var id = typeof(IAudioEndpointVolume).GUID; ((IMMDeviceEnumerator)(new DeviceEnumerator())).GetDefaultAudioEndpoint(0, 1, out device); device.Activate(ref id, 23, IntPtr.Zero, out volume); return volume; }
  public static int Level { get { float level; Output().GetMasterVolumeLevelScalar(out level); return (int)Math.Round(level * 100); } set { Output().SetMasterVolumeLevelScalar(value / 100f, IntPtr.Zero); } }
  public static void Mute(bool on) { Output().SetMute(on, IntPtr.Zero); }
}
'@
`;

const FAILED = "unelora-failed:";

/** Runs a script of ours; a value from outside goes in through literal(). Encoded, so no shell reads it on the way. */
async function powershell(run, script, signal) {
  const whole = `$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';[Console]::OutputEncoding=[Text.Encoding]::UTF8;try{${script}
}catch{"${FAILED}"+$_.Exception.Message}`;
  const said = (await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(whole, "utf16le").toString("base64")], signal)).trim();
  // Node names a failed program by its whole command, which here hides the cause behind an unreadable block.
  const failed = said.lastIndexOf(FAILED);
  if (failed !== -1) throw new Error(`Windows said: ${said.slice(failed + FAILED.length).trim()}`);
  return said;
}

/** PowerShell also ends a literal at the typographic single quotes. */
const literal = (text) => `'${text.replace(/['‘’‚‛]/gu, "$&$&")}'`;

export const windowsApps = async (run, signal) =>
  [JSON.parse(await powershell(run, "ConvertTo-Json -Compress @(Get-StartApps | Select-Object Name, AppID)", signal) || "[]")].flat().map((app) => ({ name: app.Name, id: app.AppID }));

export const openWindowsApp = (app, run, signal) => powershell(run, `Start-Process ${literal(`shell:AppsFolder\\${app.id}`)}`, signal);

export const openWindowsSite = (site, run, signal) => powershell(run, `Start-Process ${literal(site)}`, signal);

export async function windowsPrograms(run, signal) {
  const names = JSON.parse(await powershell(run, "ConvertTo-Json -Compress @(Get-Process | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -ExpandProperty ProcessName -Unique)", signal) || "[]");
  return openApps([names].flat().map((name) => ({ app_name: `${name}.exe` })));
}

/** Asks its windows to close, as their own X does, and says whether any is still open. */
export async function closeWindowsProgram(program, run, signal) {
  const own = `Get-Process -Name ${literal(program.replace(/\.exe$/iu, ""))} -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 }`;
  return (await powershell(run, `${own} | ForEach-Object { [void]$_.CloseMainWindow() }; Start-Sleep -Milliseconds 1200; @(${own}).Count`, signal)) === "0";
}

export async function windowsVolume(command, run, signal) {
  const wanted = command.to === undefined ? `[Math]::Min(100,[Math]::Max(0,[Sound]::Level+(${command.by})))` : String(command.to);
  const audible = (command.by ?? 1) > 0 ? "if ($wanted -gt 0) { [Sound]::Mute($false) };" : "";
  return Number(await powershell(run, `${AUDIO}$wanted=${wanted}; [Sound]::Level=$wanted; ${audible} [Sound]::Level`, signal));
}

export const windowsMute = (on, run, signal) => powershell(run, `${AUDIO}[Sound]::Mute($${on})`, signal);

export async function windowsBattery(run, signal) {
  const power = JSON.parse(await powershell(run, "Add-Type -AssemblyName System.Windows.Forms; $p=[System.Windows.Forms.SystemInformation]::PowerStatus; ConvertTo-Json -Compress @{ none=[bool]($p.BatteryChargeStatus -band 128); known=([int]$p.BatteryChargeStatus -ne 255); level=[int]($p.BatteryLifePercent*100); plugged=($p.PowerLineStatus -eq 'Online') }", signal));
  if (power.none || !power.known) throw new Error("this computer has no battery");
  return { level: power.level, plugged: power.plugged };
}

const RUN = "'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'";
const STARTS = `$run=Get-Item -Path ${RUN} -ErrorAction SilentlyContinue; $names=@(); if ($run) { $names+=@($run.Property) }; $names+=@(Get-ChildItem -Path ([Environment]::GetFolderPath('Startup')) -Filter *.lnk -ErrorAction SilentlyContinue | Select-Object -ExpandProperty BaseName); ConvertTo-Json -Compress @($names)`;

/** The apps Windows opens when this person signs in. */
export function windowsStartup(app, run, signal) {
  const ask = async (change = "") => [JSON.parse(await powershell(run, `${change}${STARTS}`, signal) || "[]")].flat().filter((name) => typeof name === "string");
  return {
    list: () => ask(),
    add: () => ask(`if (-not (Test-Path ${RUN})) { [void](New-Item -Path ${RUN} -Force) }; Set-ItemProperty -Path ${RUN} -Name ${literal(app.name)} -Value ${literal(`explorer.exe "shell:AppsFolder\\${app.id}"`)}; `),
    remove: () => ask(`Remove-ItemProperty -Path ${RUN} -Name ${literal(app.name)}; `),
  };
}

export const windowsFrontApp = (run, signal) => powershell(run, `Add-Type -Namespace Unelora -Name Front -MemberDefinition '[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr window, out uint id);'; $id=[uint32]0; [void][Unelora.Front]::GetWindowThreadProcessId([Unelora.Front]::GetForegroundWindow(), [ref]$id); if ($id -ne 0) { (Get-Process -Id $id).ProcessName }`, signal);
