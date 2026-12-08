import { existsSync } from "node:fs";
import { createPhoneSenses } from "./phone-senses.ts";
import { createPhoneSensesRoutes } from "./routes/phone-senses.ts";
import { createVoiceProxyRoute } from "./routes/voice-proxy.ts";
import { createVoiceRoutes } from "./routes/voice.ts";
import type { RouteHandler } from "./routes/table.ts";
import { NaturalVoice } from "./voice/natural-voice.ts";

/** The phone's senses and the free call's natural voice. The voice is the service beside Unelora when its socket exists, else one run here. */
export function createPhoneCompanion(dataDir: string, voiceSocket = process.env.UNELORA_VOICE_SOCKET ?? "/run/unelora/voice.sock") {
  const senses = createPhoneSenses({ dataDir });
  const voice = existsSync(voiceSocket) ? createVoiceProxyRoute(voiceSocket) : createVoiceRoutes(new NaturalVoice({ dataDir, keep: ["es"] }));
  const routes: RouteHandler[] = [createPhoneSensesRoutes(senses), voice];
  return { senses, routes };
}
