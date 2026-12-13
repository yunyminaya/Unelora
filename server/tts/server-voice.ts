import type { AppConfig } from "../config.ts";
import { voiceCredential } from "../included-services.ts";
import { systemVoicesAvailable } from "./system-voices.ts";

/** Whether the voice service the person picked in Settings can speak: a pick with no key left voice silent. */
function chosenCanSpeak(cfg: AppConfig, platform: string): boolean {
  const tts = cfg.tts;
  switch (tts?.provider) {
    case "elevenlabs": return Boolean(voiceCredential(tts.key));
    case "fish": return Boolean(tts.fishKey);
    case "gemini": return Boolean(tts.geminiKey);
    case "cartesia": return Boolean(tts.cartesiaKey);
    case "openai": return Boolean(cfg.openai?.key);
    case "deepseek": return Boolean(cfg.deepseek?.key);
    case "xai": return Boolean(cfg.xai?.key);
    case "system": return systemVoicesAvailable(platform);
    case "chatterbox": return Boolean(tts.baseUrl?.trim());
    default: return false;
  }
}

/** OMB_VOICE_SERVER: an OpenAI-compatible speech server beside this one (deploy/docker-compose.yml, profile `voice`).
 * It speaks unless the person chose a voice service that can speak (its key is set) or has an ElevenLabs key. */
export function withServerVoice(cfg: AppConfig, env: NodeJS.ProcessEnv = process.env, platform: string = process.platform): AppConfig {
  const baseUrl = env.OMB_VOICE_SERVER?.trim();
  if (!baseUrl || !/^https?:\/\//i.test(baseUrl)) return cfg;
  if (cfg.tts?.provider ? chosenCanSpeak(cfg, platform) : voiceCredential(cfg.tts?.key)) return cfg;
  return {
    ...cfg,
    tts: {
      ...cfg.tts,
      provider: "chatterbox",
      baseUrl,
      model: picked(cfg, "model") || env.OMB_VOICE_MODEL?.trim() || "kokoro",
      voice: picked(cfg, "voice") || env.OMB_VOICE?.trim() || "ef_dora",
    },
  };
}

/** A model or voice picked for another service (an ElevenLabs id) means nothing to the server's voice. */
function picked(cfg: AppConfig, field: "model" | "voice"): string | undefined {
  const provider = cfg.tts?.provider;
  return !provider || provider === "chatterbox" ? cfg.tts?.[field]?.trim() || undefined : undefined;
}
