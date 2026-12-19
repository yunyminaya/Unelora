import { desktopCapabilitiesNow } from "./desktop";

export type RemoteVoiceProvider = "host" | "system";

type Preferences = {
  provider?: RemoteVoiceProvider;
  voices?: Record<string, string>;
};

const STORAGE_KEY = "unelora.remote-voice.v1";

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function read(): Preferences {
  try {
    const value = storage()?.getItem(STORAGE_KEY);
    if (!value) return {};
    const parsed = JSON.parse(value) as Preferences;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function write(next: Preferences): void {
  try {
    storage()?.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
  }
}

let serverSpeaks = false;

/** Whether the connected server has a voice service of its own set up; with none, this computer reads its replies. */
export function noteServerVoice(tts: { provider?: string; configured?: boolean } | null | undefined): void {
  serverSpeaks = tts?.configured === true && tts.provider !== "system";
}

/** A saved server's page in the Mac or Windows app, whose person allowed it the microphone. */
function onServerPage(): boolean {
  const { remote, dictation } = desktopCapabilitiesNow();
  return remote === true && dictation.available && dictation.onDevice && !serverSpeaks;
}

export function localSystemVoicesAvailable(): boolean {
  return (
    typeof window !== "undefined" &&
    ((window.ogb?.remoteClient?.active === true && window.ogb.platform === "darwin") || onServerPage()) &&
    typeof window.speechSynthesis !== "undefined" &&
    typeof window.SpeechSynthesisUtterance !== "undefined"
  );
}

export function remoteVoiceProvider(): RemoteVoiceProvider {
  const provider = read().provider;
  return provider === "host" ? "host" : "system";
}

export function setRemoteVoiceProvider(provider: RemoteVoiceProvider): void {
  write({ ...read(), provider });
}

export function remoteSystemVoice(botId?: string): string {
  if (!botId) return "";
  return read().voices?.[botId] ?? "";
}

export function setRemoteSystemVoice(botId: string, voiceId: string): void {
  const current = read();
  write({
    ...current,
    voices: {
      ...current.voices,
      [botId]: voiceId,
    },
  });
}

export function localSystemVoiceActive(): boolean {
  return localSystemVoicesAvailable() && remoteVoiceProvider() === "system";
}

export type LocalSystemVoice = {
  id: string;
  label: string;
  description?: string;
};

export function listLocalSystemVoices(): LocalSystemVoice[] {
  if (!localSystemVoicesAvailable()) return [];
  return window.speechSynthesis.getVoices().map((voice) => ({
    id: voice.voiceURI,
    label: voice.name,
    description: voice.lang || undefined,
  }));
}

// macOS 27 names these voices in its own language.
const QUALITY = [/premium|superior/i, /enhanced|mejorada/i];
const quality = (voice: SpeechSynthesisVoice) => {
  const at = QUALITY.findIndex((name) => name.test(voice.name));
  return at < 0 ? QUALITY.length : at;
};

/** The best installed voice for a language: the person's own system voice when it speaks it, unless a fuller one is installed. */
export function bestLocalVoice(language: "es" | "en"): SpeechSynthesisVoice | null {
  if (!localSystemVoicesAvailable()) return null;
  const speaks = window.speechSynthesis.getVoices().filter((voice) => voice.localService !== false && voice.lang.toLowerCase().startsWith(language));
  return speaks.sort((a, b) => quality(a) - quality(b) || Number(b.default) - Number(a.default))[0] ?? null;
}

export function resolveLocalSystemVoice(voiceId: string): SpeechSynthesisVoice | null {
  if (!localSystemVoicesAvailable() || !voiceId) return null;
  return (
    window.speechSynthesis
      .getVoices()
      .find((voice) => voice.voiceURI === voiceId || voice.name === voiceId) ?? null
  );
}
