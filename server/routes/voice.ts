import { Readable } from "node:stream";
import { z } from "zod";
import type { NaturalVoiceState, VoiceLanguage } from "../voice/natural-voice.ts";
import { PASS, type RouteHandler } from "./table.ts";
import { spokenNumbers } from "../voice/spoken-numbers.ts";

export interface VoiceRouteDeps {
  state(language: VoiceLanguage): NaturalVoiceState;
  warm(language: VoiceLanguage): void;
  speak(text: string, language: VoiceLanguage, signal?: AbortSignal): Promise<Response | null>;
}

const language = z.enum(["es", "en"]);
const speakBody = z.object({ text: z.string().trim().min(1).max(1_200), language }).strict();
const warmBody = z.object({ language }).strict();

/**
 * POST /api/voice/speak streams a WAV of `text` in this computer's natural voice;
 * 503 `{ state }` while it is being installed or loaded, so the app speaks with its own voice meanwhile.
 * POST /api/voice/warm starts preparing it when a call begins.
 */
export function createVoiceRoutes(deps: VoiceRouteDeps): RouteHandler {
  return async ({ req, res, path, method, json, readBody }) => {
    if (!path.startsWith("/api/voice/")) return PASS;
    const body = method === "POST" ? await readBody(req).catch(() => undefined) : undefined;

    if (method === "POST" && path === "/api/voice/warm") {
      const parsed = warmBody.safeParse(body);
      if (!parsed.success) return json(res, 400, { error: "Say which language to prepare." });
      deps.warm(parsed.data.language);
      return json(res, 202, { state: deps.state(parsed.data.language) });
    }

    if (method === "POST" && path === "/api/voice/speak") {
      const parsed = speakBody.safeParse(body);
      if (!parsed.success) return json(res, 400, { error: "The text to speak was not valid." });
      const abort = new AbortController();
      res.on("close", () => abort.abort());
      const audio = await deps.speak(spokenNumbers(parsed.data.text, parsed.data.language), parsed.data.language, abort.signal).catch(() => null);
      if (!audio?.ok || !audio.body) return json(res, 503, { state: deps.state(parsed.data.language) });
      res.writeHead(200, { "content-type": "audio/wav", "cache-control": "no-store" });
      Readable.fromWeb(audio.body as import("node:stream/web").ReadableStream).on("error", () => res.destroy()).pipe(res);
      return;
    }

    return PASS;
  };
}
