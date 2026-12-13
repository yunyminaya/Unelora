import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { AppConfig } from "../config.ts";
import { describeVoice, listVoices, speak, voiceReady } from "./index.ts";
import { withServerVoice } from "./server-voice.ts";

const config = (tts?: AppConfig["tts"]) => ({ tts }) as AppConfig;
const env = { OMB_VOICE_SERVER: "http://voice:8880" };

afterEach(() => vi.unstubAllEnvs());

describe("the voice server beside this one", () => {
  it("speaks when the person has chosen no voice service", () => {
    expect(withServerVoice(config(), env).tts).toMatchObject({ provider: "chatterbox", baseUrl: "http://voice:8880", model: "kokoro", voice: "ef_dora" });
    expect(withServerVoice(config({ voice: "em_alex" }), env).tts?.voice).toBe("em_alex");
  });

  it("never replaces a key, a provider or a server the person set", () => {
    for (const tts of [{ key: "k" }, { provider: "fish" as const, fishKey: "f" }, { provider: "chatterbox" as const, baseUrl: "http://mine:1" }]) {
      const cfg = config(tts);
      expect(withServerVoice(cfg, env)).toBe(cfg);
    }
  });

  it("stays off without an http address", () => {
    const cfg = config();
    expect(withServerVoice(cfg, {})).toBe(cfg);
    expect(withServerVoice(cfg, { OMB_VOICE_SERVER: "file:///etc" })).toBe(cfg);
  });

  it("lists its voices and speaks through it", async () => {
    const bodies: unknown[] = [];
    const server = createServer(async (req, res) => {
      if (req.url === "/v1/audio/voices") return void res.end(JSON.stringify({ voices: [{ id: "ef_dora", name: "ef_dora" }] }));
      let raw = "";
      for await (const part of req) raw += part;
      bodies.push(JSON.parse(raw));
      res.setHeader("content-type", "audio/wav");
      res.end("RIFF");
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    try {
      vi.stubEnv("OMB_VOICE_SERVER", `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
      expect(describeVoice(config())).toMatchObject({ configured: true, ready: true, provider: "chatterbox" });
      expect(voiceReady(config())).toBe(true);
      expect(await listVoices(config())).toEqual([{ id: "ef_dora", label: "ef_dora" }]);
      const audio = await speak(config(), "Hola, soy tu agente.");
      expect(audio.mime).toBe("audio/wav");
      expect(bodies).toEqual([{ model: "kokoro", input: "Hola, soy tu agente.", voice: "ef_dora", response_format: "wav" }]);
    } finally {
      server.close();
    }
  });
});

describe("a voice service picked with nothing to speak with", () => {
  it("lets the server's voice speak instead of staying silent", () => {
    for (const tts of [{ provider: "elevenlabs" as const }, { provider: "fish" as const, voice: "x" }, { provider: "openai" as const }, { provider: "system" as const }]) {
      expect(withServerVoice(config(tts), env, "linux").tts).toMatchObject({ provider: "chatterbox", baseUrl: "http://voice:8880", model: "kokoro", voice: "ef_dora" });
    }
  });

  it("keeps a picked service that can speak", () => {
    for (const cfg of [config({ provider: "fish", fishKey: "f" }), config({ provider: "system" }), { tts: { provider: "openai" }, openai: { key: "o" } } as AppConfig]) {
      expect(withServerVoice(cfg, env, "darwin")).toBe(cfg);
    }
  });
});
