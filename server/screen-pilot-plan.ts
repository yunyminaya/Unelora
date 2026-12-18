import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProviderInstance } from "./contracts.ts";
import { screenPilotPrompt, type ScreenPilotTurn } from "./screen-pilot-prompt.ts";

export type SeeingEngine = Pick<ProviderInstance, "seesImages" | "generateMemoryText" | "generateText">;

const PLAN_TIMEOUT_MS = 60_000;
const failure = (message: string, status: number) => Object.assign(new Error(message), { status });
const isJpeg = (bytes: Buffer) => bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;

/** One ticket per screen_pilot job: the Mac doing the job asks the job's bot for its next orders with it, and no one
 * else can name a bot. */
export function createScreenPilotPlans({ engineOf }: { engineOf: (botId: string) => SeeingEngine | null }) {
  const tickets = new Map<string, string>();

  async function* orders(engine: SeeingEngine, turn: ScreenPilotTurn, picture: Buffer): AsyncGenerator<string> {
    const see = engine.generateMemoryText ?? engine.generateText;
    if (!engine.seesImages || !see) throw failure("El motor de este agente no ve la pantalla: elige uno que vea imágenes, como Codex.", 409);
    const folder = mkdtempSync(join(tmpdir(), "omb-screen-pilot-"));
    try {
      const image = join(folder, "screen.jpg");
      writeFileSync(image, picture, { mode: 0o600 });
      const text = await see(screenPilotPrompt(turn), { images: [image], timeoutMs: PLAN_TIMEOUT_MS, finalTextOnly: true });
      for (const line of text.split("\n")) if (line.trim()) yield `${line.trim()}\n`;
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }

  return {
    open(botId: string): string {
      const ticket = randomUUID();
      tickets.set(ticket, botId);
      return ticket;
    },
    close(ticket: string) { tickets.delete(ticket); },
    plan(ticket: string, turn: ScreenPilotTurn): AsyncIterable<string> {
      const botId = tickets.get(ticket);
      const engine = botId ? engineOf(botId) : null;
      if (!engine) throw failure("Este encargo de pantalla ya terminó.", 404);
      const picture = Buffer.from(String(turn.image ?? ""), "base64");
      if (!isJpeg(picture)) throw failure("La imagen de la pantalla no es un JPEG.", 400);
      return orders(engine, turn, picture);
    },
  };
}

export type ScreenPilotPlans = ReturnType<typeof createScreenPilotPlans>;
