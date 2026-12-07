import { describe, expect, it } from "vitest";
import { installArgs } from "../voice/natural-voice.ts";
import { createVoiceRoutes } from "./voice.ts";
import { PASS } from "./table.ts";

function call(handler: ReturnType<typeof createVoiceRoutes>, path: string, body: unknown) {
  const sent: { status?: number; body?: unknown } = {};
  const res = { on() {}, headersSent: false, writableEnded: false } as never;
  const out = handler({
    req: {} as never, res, path, method: "POST", auth: {} as never,
    json: (_res: unknown, status: number, payload: unknown) => { sent.status = status; sent.body = payload; },
    readBody: async () => body,
  } as never);
  return out.then((result) => ({ result, ...sent }));
}

describe("voice routes", () => {
  it("answers 503 with the state while the natural voice is still being prepared", async () => {
    const warmed: string[] = [];
    const handler = createVoiceRoutes({ state: () => "installing", warm: (l) => warmed.push(l), speak: async () => null });
    expect(await call(handler, "/api/voice/speak", { text: "Hola", language: "es" })).toMatchObject({ status: 503, body: { state: "installing" } });
    expect(await call(handler, "/api/voice/warm", { language: "en" })).toMatchObject({ status: 202 });
    expect(warmed).toEqual(["en"]);
  });

  it("refuses an unknown language or empty text, and leaves other paths alone", async () => {
    const handler = createVoiceRoutes({ state: () => "ready", warm: () => {}, speak: async () => null });
    expect(await call(handler, "/api/voice/speak", { text: "Hi", language: "fr" })).toMatchObject({ status: 400 });
    expect(await call(handler, "/api/voice/speak", { text: "  ", language: "en" })).toMatchObject({ status: 400 });
    expect((await call(handler, "/api/other", {})).result).toBe(PASS);
  });

  it("installs the CPU build of torch on Linux, where PyPI's default is the CUDA one", () => {
    expect(installArgs("linux")).toContain("https://download.pytorch.org/whl/cpu");
    expect(installArgs("darwin")).not.toContain("https://download.pytorch.org/whl/cpu");
  });
});
