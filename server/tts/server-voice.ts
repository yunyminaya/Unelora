import type { AppConfig } from "../config.ts";
import { voiceCredential } from "../included-services.ts";

/** OMB_VOICE_SERVER: an OpenAI-compatible speech server beside this one (deploy/docker-compose.yml, profile `voice`). */
export function withServerVoice(cfg: AppConfig, env: NodeJS.ProcessEnv = process.env): AppConfig {
  const baseUrl = env.OMB_VOICE_SERVER?.trim();
  if (!baseUrl || !/^https?:\/\//i.test(baseUrl)) return cfg;
  const chosen = cfg.tts?.provider;
  const own = cfg.tts?.baseUrl?.trim();
  if (chosen ? chosen !== "chatterbox" || own : voiceCredential(cfg.tts?.key)) return cfg;
  return {
    ...cfg,
    tts: {
      ...cfg.tts,
      provider: "chatterbox",
      baseUrl,
      model: cfg.tts?.model?.trim() || env.OMB_VOICE_MODEL?.trim() || "kokoro",
      voice: cfg.tts?.voice?.trim() || env.OMB_VOICE?.trim() || "ef_dora",
    },
  };
}
