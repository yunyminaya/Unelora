// Linux dictation with Whisper on this computer: no key, no audio leaves it. Run by linux-speech.mjs as plain Node.
// Same output as speech-helper.swift, one JSON object per line on stdout:
//   {"partial":true,"text":"…"}     once speech is heard
//   {"partial":false,"text":"..."}  final result, then exit 0
//   {"error":"..."}                 then exit 1
// "finish" on stdin ends the audio and sends the final result; stdin closing exits at once without one.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";

const RATE = 16_000;
const FRAME_BYTES = RATE / 1000 * 32 * 2;
const FRAME_MS = 32;
const SPEECH_RMS = 0.015;
const SPEECH_FRAMES = 3;
const LEAD_FRAMES = 15;
const TAIL_FRAMES = 13;
// Whisper hears at most 30 seconds at a time.
const WINDOW_SAMPLES = RATE * 28;

const { values } = parseArgs({ options: {
  engine: { type: "string" }, model: { type: "string" }, recorder: { type: "string" },
  "endpoint-ms": { type: "string", default: "0" }, "max-ms": { type: "string", default: "300000" },
} });
const endpointMs = Number(values["endpoint-ms"]);
const maxFrames = Number(values["max-ms"]) / FRAME_MS;
const [recorder, ...recorderArgs] = JSON.parse(values.recorder);

const say = line => new Promise(resolve => process.stdout.write(`${JSON.stringify(line)}\n`, resolve));
const fail = async reason => { await say({ error: reason }); process.exit(1); };

const levels = [];
const frames = [];
let pending = Buffer.alloc(0), loud = 0, quietMs = 0, first = -1, last = -1, finishing = false;

function toSamples(frame) {
  const samples = new Float32Array(frame.length / 2);
  for (let i = 0; i < samples.length; i += 1) samples[i] = frame.readInt16LE(i * 2) / 32_768;
  return samples;
}

function hear(frame) {
  const samples = toSamples(frame);
  const level = Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length);
  frames.push(samples);
  levels.push(level);
  if (level > SPEECH_RMS) {
    loud += 1;
    quietMs = 0;
    last = frames.length - 1;
    if (loud === SPEECH_FRAMES && first < 0) {
      first = Math.max(0, frames.length - SPEECH_FRAMES - LEAD_FRAMES);
      void say({ partial: true, text: "…" });
    }
  } else {
    loud = 0;
    if (first >= 0) quietMs += FRAME_MS;
  }
  if (frames.length >= maxFrames || (endpointMs > 0 && first >= 0 && quietMs >= endpointMs)) void finish();
}

/** Where to cut a long recording: the quietest frame in the last quarter of the window, so no word is split. */
function windowEnd(from, to) {
  const size = WINDOW_SAMPLES / frames[0].length;
  if (to - from <= size) return to;
  let cut = Math.floor(from + size);
  for (let i = cut; i > from + size * 0.75; i -= 1) if (levels[i] < levels[cut]) cut = i;
  return cut;
}

function transcribe() {
  const { OfflineRecognizer } = createRequire(path.join(values.engine, "index.js"))("sherpa-onnx-node");
  const file = name => path.join(values.model, name);
  const engine = new OfflineRecognizer({
    featConfig: { sampleRate: RATE, featureDim: 80 },
    modelConfig: {
      whisper: { encoder: file("base-encoder.int8.onnx"), decoder: file("base-decoder.int8.onnx"), language: "", task: "transcribe", tailPaddings: -1 },
      tokens: file("base-tokens.txt"), numThreads: 2, provider: "cpu", debug: 0,
    },
  });
  const texts = [];
  const end = Math.min(frames.length, last + 1 + TAIL_FRAMES);
  for (let from = first; from < end;) {
    const to = windowEnd(from, end);
    const part = frames.slice(from, to);
    const samples = new Float32Array(part.reduce((total, frame) => total + frame.length, 0));
    part.reduce((at, frame) => { samples.set(frame, at); return at + frame.length; }, 0);
    const stream = engine.createStream();
    stream.acceptWaveform({ sampleRate: RATE, samples });
    engine.decode(stream);
    texts.push(engine.getResult(stream).text.trim());
    from = to;
  }
  return texts.filter(Boolean).join(" ");
}

async function finish() {
  if (finishing) return;
  finishing = true;
  mic.kill();
  try {
    await say({ partial: false, text: first < 0 ? "" : transcribe() });
  } catch (error) {
    process.stderr.write(`${error?.stack ?? error}\n`);
    await fail("helper-exited");
  }
  process.exit(0);
}

const mic = spawn(recorder, recorderArgs, { stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
mic.on("error", () => { if (!finishing) void fail("mic-failed"); });
mic.on("close", () => { if (!finishing) void (frames.length ? finish() : fail("mic-failed")); });
mic.stdout.on("data", chunk => {
  pending = Buffer.concat([pending, chunk]);
  while (!finishing && pending.length >= FRAME_BYTES) {
    hear(pending.subarray(0, FRAME_BYTES));
    pending = pending.subarray(FRAME_BYTES);
  }
});
process.on("exit", () => mic.kill());
const commands = createInterface({ input: process.stdin });
commands.on("line", line => { if (line.trim() === "finish") void finish(); });
commands.on("close", () => { if (!finishing) process.exit(0); });
