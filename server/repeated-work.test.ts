import { describe, expect, it } from "vitest";

import { RepeatedWork } from "./repeated-work.ts";

const job = (ask: string, more: Partial<Parameters<RepeatedWork["note"]>[0]> = {}) => ({ botId: "b", threadId: "t", steps: 4, at: 1_000, ask, ...more });

describe("repeated work", () => {
  it("returns the asks on the third job of a kind, said in different words and chats, and only once", () => {
    const work = new RepeatedWork();
    expect(work.note(job("Cóbrale las facturas a Luis por correo", { threadId: "a" }))).toBeNull();
    expect(work.note(job("manda un email de cobro por la deuda de Luis", { threadId: "b" }))).toBeNull();
    const asks = work.note(job("Envía un correo a Luis, que debe facturas", { threadId: "c" }));
    expect(asks).toHaveLength(3);
    expect(work.note(job("correo a Luis por las facturas que debe"))).toBeNull();
  });

  it.each([
    ["haz el informe de ventas de enero", "prepara el reporte de ventas de febrero", "dame el informe de ventas de marzo"],
    ["make the January sales report", "prepare the sales report for February", "send me the March sales report"],
  ])("sees one job when only the verb and the month change: %s", (first, second, third) => {
    const work = new RepeatedWork();
    expect(work.note(job(first))).toBeNull();
    expect(work.note(job(second))).toBeNull();
    expect(work.note(job(third))).toHaveLength(3);
  });

  it("does not join jobs that share only a verb, a month and small words", () => {
    const work = new RepeatedWork();
    for (const ask of ["prepara el viaje para enero con Ana", "prepara la nomina para enero con Luis", "prepara el video para enero con Eva"]) expect(work.note(job(ask))).toBeNull();
  });

  it("does not join different jobs, another bot's, short answers or a bare go-ahead", () => {
    const work = new RepeatedWork();
    for (const ask of ["precio del hotel en Miami", "precio del camión usado", "precio de la casa en Tampa", "sí", "dale", "ok"]) expect(work.note(job(ask))).toBeNull();
    for (const botId of ["x", "y", "z"]) expect(work.note(job("publica un video en instagram", { botId }))).toBeNull();
    for (let n = 0; n < 5; n += 1) expect(work.note(job("clima de hoy en Tampa", { steps: 1 }))).toBeNull();
  });

  it("survives a restart, forgets old jobs and what was deleted, and never keeps a key", () => {
    const work = new RepeatedWork();
    work.note(job("publica un video en instagram con sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789"));
    expect(JSON.stringify(work.state)).not.toContain("abcdefghijklmnop");
    work.note(job("publica un video en instagram", { threadId: "gone" }));
    const again = new RepeatedWork(JSON.parse(JSON.stringify(work.state)));
    expect(again.drop({ threadId: "gone" })).toBe(true);
    expect(again.note(job("publica un video en instagram"))).toBeNull();
    const old = new RepeatedWork(work.state);
    expect(old.note(job("publica un video en instagram", { at: 1_000 + 90 * 24 * 3_600_000 }))).toBeNull();
    expect(new RepeatedWork({ jobs: [null, { botId: 1 }], offered: "x" }).state).toEqual({ jobs: [], offered: [] });
  });
});
