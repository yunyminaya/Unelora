import { expect, it } from "vitest";
import { captureChatTurn } from "./capture-turn.ts";
import type { Message } from "./store.ts";

let n = 0;
const line = (role: "user" | "bot", text: string | undefined, more: Partial<Message> = {}): Message => ({ id: `m${(n += 1)}`, at: n, role, kind: "text", text, ...more }) as Message;

it("reads everything the person said for a turn, not only their last line", () => {
  const path = [line("user", "old"), line("bot", "answered", { turnId: "t0" }), line("user", "Mi mamá se llama Rosa"), line("user", "y vive en Tampa"), line("bot", "Anotado", { turnId: "t1" })];
  expect(captureChatTurn(path, "t1")).toEqual({ person: "Mi mamá se llama Rosa\ny vive en Tampa", bot: "Anotado", owner: true, turnId: "t1" });
});

it("keeps what was added while the bot worked", () => {
  const path = [line("user", "Busca vuelos"), line("bot", "Buscando", { turnId: "t1" }), line("user", "soy alérgico al maní"), line("bot", "Listo", { turnId: "t1" })];
  expect(captureChatTurn(path, "t1")?.person).toBe("Busca vuelos\nsoy alérgico al maní");
});

it("keeps the person's words of an answer cut short before it said anything", () => {
  const path = [line("user", "Trabajo de noche"), line("bot", undefined, { kind: "activity", turnId: "t1" })];
  expect(captureChatTurn(path, "t1")).toMatchObject({ person: "Trabajo de noche", bot: "" });
});

it("is not the owner's when someone else spoke, and nothing when another bot asked", () => {
  const sender = { id: "p", name: "Ana" } as Message["sender"];
  expect(captureChatTurn([line("user", "hola a todos", { sender }), line("bot", "hola", { turnId: "t1" })], "t1")).toMatchObject({ owner: false });
  const peerAsk = { botId: "b", name: "Pixel" } as unknown as Message["peerAsk"];
  expect(captureChatTurn([line("user", "haz esto", { peerAsk }), line("bot", "hecho", { turnId: "t1" })], "t1")).toBeNull();
  expect(captureChatTurn([line("user", "hola")], "t1")).toBeNull();
});
