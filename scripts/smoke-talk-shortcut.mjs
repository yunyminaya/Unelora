// Run by Electron on a real desktop: the talk shortcut is pressed as a person would, and the speech helper answers.
// Linux: a spoken sentence plays into the default microphone (UNELORA_SPEECH_WAV) and must come back as text.
// Windows runners have no microphone: the keys the helper watches are pressed and let go instead.
import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { app, globalShortcut } from "electron";
import { createSpeechInstall } from "../electron/linux-speech.mjs";
import { startSpeech } from "../electron/speech.mjs";
import { createTalkShortcut } from "../electron/talk-shortcut.mjs";
import capabilities from "../electron/capabilities.cjs";

const scratch = mkdtempSync(path.join(tmpdir(), "unelora-talk-smoke-"));
app.setPath("userData", scratch);
app.disableHardwareAcceleration();
const deadline = setTimeout(() => { console.error("timed out"); app.exit(1); }, 8 * 60_000);

const powershell = script => {
  const file = path.join(scratch, "keys.ps1");
  writeFileSync(file, script);
  return execFileSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", file], { encoding: "utf8" });
};
const KEYBOARD = `Add-Type -Namespace Smoke -Name Input -MemberDefinition '[DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint flags, System.UIntPtr extra);'
function Press($key, $up) { [Smoke.Input]::keybd_event($key, 0, $(if ($up) { 2 } else { 0 }), [UIntPtr]::Zero) }
`;

const pressed = () => new Promise((resolve, reject) => {
  const saved = { talkShortcut: () => true, talkKey: () => "ctrl-opt-space", setTalkShortcut() {}, setTalkKey() {} };
  const shortcut = createTalkShortcut({ globalShortcut, prefs: saved, available: () => capabilities.nativeDesktopActions(process.platform).talkShortcut, onPress: () => resolve(shortcut) });
  const { available, taken, keys } = shortcut.state();
  console.log("shortcut", { available, taken, label: keys[0].label });
  if (!available || taken) { reject(new Error("the shortcut was not taken")); return; }
  if (process.platform === "linux") execFile("xdotool", ["key", "ctrl+alt+space"], error => { if (error) reject(error); });
  else powershell(`${KEYBOARD}Press 0x11; Press 0x12; Press 0x20; Start-Sleep -Milliseconds 200; Press 0x20 $true; Press 0x12 $true; Press 0x11 $true`);
});

const listen = options => new Promise(resolve => {
  let text = "";
  startSpeech({ transcript: line => { text = line.text; }, end: info => resolve({ ...info, text }), replaced() {} }, options);
});

async function linux(shortcut) {
  const options = { finishOnRelease: shortcut.releaseModifiers() };
  assert.equal((await listen(options)).reason, "speech-preparing");
  await createSpeechInstall({ directory: path.join(scratch, "speech"), log: console.log }).start();
  let heard;
  for (let wait = 0; wait < 100; wait += 1) {
    const speaker = setTimeout(() => spawn("paplay", [process.env.UNELORA_SPEECH_WAV], { stdio: "inherit" }), 1_000);
    const started = Date.now();
    heard = await listen(options);
    if (heard.reason !== "speech-preparing") { console.log("heard", heard, `${Date.now() - started} ms`); break; }
    clearTimeout(speaker);
    await new Promise(resolve => setTimeout(resolve, 3_000));
  }
  assert.equal(heard.reason, "completed");
  assert.match(heard.text.toLowerCase(), /correo/);
}

function windows() {
  const helper = readFileSync(new URL("../electron/resources/speech-helper-windows.ps1", import.meta.url), "utf8");
  const watching = helper.slice(helper.indexOf("$held = @()"), helper.indexOf("try {\n  Add-Type -AssemblyName System.Speech".replaceAll("\n", helper.includes("\r\n") ? "\r\n" : "\n")));
  assert.match(watching, /function Test-Released/);
  const out = powershell(`$FinishOnRelease = 'control,option'\n${watching}\n${KEYBOARD}
Press 0x11; Press 0x12; Start-Sleep -Milliseconds 200
"held:$(Test-Released)"
Press 0x12 $true; Start-Sleep -Milliseconds 200
"released:$(Test-Released)"
Press 0x11 $true`);
  console.log(out.trim());
  assert.match(out, /held:False\s+released:True/);
}

app.whenReady().then(async () => {
  try {
    const shortcut = await pressed();
    console.log("pressed");
    if (process.platform === "linux") await linux(shortcut); else windows();
    shortcut.close();
    console.log("ok");
    clearTimeout(deadline);
    rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
    app.exit(0);
  } catch (error) {
    console.error(error);
    app.exit(1);
  }
});
