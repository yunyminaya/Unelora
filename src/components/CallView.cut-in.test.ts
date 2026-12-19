// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  dispatch: vi.fn(), speak: vi.fn(), stop: vi.fn(), transcript: (_line: { text: string; partial: boolean }) => {}, end: (_info: { code: number }) => {}, finish: () => {},
  state: { status: "idle" } as { status: string; caption?: string },
}));
vi.mock("@/state/store", async (load) => ({
  ...(await load<typeof import("@/state/store")>()),
  useStoreDispatch: () => h.dispatch,
  useStore: () => ({ state: storeState, dispatch: h.dispatch }),
}));
vi.mock("@/lib/tts", async (load) => ({
  ...(await load<typeof import("@/lib/tts")>()),
  speaker: { get state() { return h.state; }, speak: h.speak, stop: h.stop, isSpeaking: () => h.state.status === "speaking" },
}));
vi.mock("@/lib/tts/useSpeech", () => ({ useSpeech: () => h.state }));

const storeState = { config: { tts: { provider: "system" } }, bots: [] };
import { endCall, startCall } from "@/lib/call";
import type { Bot } from "@/state/store";
import { CallOverlay } from "./CallView";

const atlas = {
  id: "atlas", threadId: "thread-atlas", name: "Atlas", title: "", description: "", notifications: true, color: "green",
  unread: false, messages: [], voice: "", modelSelection: { instanceId: "fake", model: "fake" },
} as unknown as Bot;
const reply = { id: "m1", role: "bot", kind: "text", text: "Hoy tienes tres citas con el contador.", at: 1 };
let root: Root;
let host: HTMLDivElement;
const speechStart = vi.fn(async () => {});

beforeEach(() => {
  window.ogb = {
    platform: "darwin", speechStart, speechStop: vi.fn(async () => {}), speechFinish: vi.fn(async () => {}),
    onSpeechTranscript: (heard: typeof h.transcript) => { h.transcript = heard; return () => {}; },
    onSpeechEnd: (ended: typeof h.end) => { h.end = ended; return () => {}; },
  } as unknown as NonNullable<Window["ogb"]>;
  h.speak.mockImplementation((text: string) => { h.state = { status: "speaking", caption: text }; return new Promise<void>((done) => { h.finish = () => { h.state = { status: "idle" }; done(); }; }); });
  h.stop.mockImplementation(() => { h.finish(); });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  startCall("atlas");
  flushSync(() => root.render(createElement(CallOverlay, { bot: atlas })));
  flushSync(() => root.render(createElement(CallOverlay, { bot: { ...atlas, messages: [reply] } as unknown as Bot })));
});
afterEach(() => {
  flushSync(() => root.unmount());
  host.remove();
  endCall();
  vi.clearAllMocks();
  h.state = { status: "idle" };
  delete window.ogb;
});

const hear = (text: string, partial = true) => flushSync(() => h.transcript({ text, partial }));
const sent = () => h.dispatch.mock.calls.map(([action]) => action).filter((action) => action.type === "send");

it("stops reading when the person talks over it and sends only their words to the same conversation", async () => {
  await vi.waitFor(() => expect(h.speak).toHaveBeenCalled());
  h.stop.mockClear();
  hear("hoy tienes tres");
  expect(h.stop).not.toHaveBeenCalled();
  hear("hoy tienes tres cancela todas");
  expect(h.stop).toHaveBeenCalledOnce();
  hear("hoy tienes tres cancela todas las citas", false);
  expect(sent()).toEqual([{ type: "send", botId: "atlas", threadId: "thread-atlas", text: "cancela todas las citas" }]);
});

it("never sends the bot's own voice, and goes back to listening after a word that only asks for quiet", async () => {
  await vi.waitFor(() => expect(h.speak).toHaveBeenCalled());
  hear("hoy tienes tres citas con el contador", false);
  expect(sent()).toEqual([]);
  h.stop.mockClear();
  speechStart.mockClear();
  hear("espera");
  expect(h.stop).toHaveBeenCalledOnce();
  hear("espera", false);
  expect(sent()).toEqual([]);
  expect(speechStart).toHaveBeenCalled();
});
