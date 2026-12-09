// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";
import type { Bot } from "@/state/store";

const fixture = vi.hoisted(() => ({ view: null as Record<string, unknown> | null, sent: [] as Array<{ path: string; method: string; body?: unknown }>, refuse: false }));
vi.mock("@/state/store", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/state/store")>();
  return {
    ...original,
    api: async (path: string, init?: { method?: string; body?: string }) => {
      if (fixture.refuse) throw new Error("forbidden");
      if (!init?.method) return fixture.view;
      fixture.sent.push({ path, method: init.method, ...(init.body ? { body: JSON.parse(init.body) } : {}) });
      fixture.view = init.method === "POST" ? { ...fixture.view, status: "scan", qr: "2@QR-PAYLOAD" } : { ...fixture.view, status: "off", qr: null, account: null };
      return fixture.view;
    },
  };
});

const { WhatsAppCard, whatsappView } = await import("./WhatsAppCard");

let host: HTMLDivElement;
let root: Root;
const bot = { id: "b1", name: "Scout" } as Bot;
const settle = async () => { for (let i = 0; i < 4; i++) await new Promise((resolve) => setTimeout(resolve, 0)); };
const mount = async () => { flushSync(() => root.render(createElement(WhatsAppCard, { bot }))); await settle(); };
const find = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = async (id: string) => { flushSync(() => find(id)!.click()); await settle(); };

beforeEach(() => {
  setLocale("en");
  Object.assign(fixture, { view: { status: "off", qr: null, account: null, actsAsOwner: true }, sent: [], refuse: false });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { flushSync(() => root.unmount()); host.remove(); });

describe("the WhatsApp card", () => {
  it("warns before linking, then shows the QR to scan with the steps on the phone", async () => {
    await mount();
    expect(find("whatsapp-start")!.textContent).toContain("doesn't officially support");
    await click("whatsapp-link-button");
    expect(fixture.sent).toEqual([{ path: "/api/whatsapp/bots/b1", method: "POST", body: { language: expect.any(String) } }]);
    expect(find("whatsapp-scan")!.querySelector("svg")).not.toBeNull();
    expect(find("whatsapp-scan")!.textContent).toContain("Linked devices");
  });

  it("once linked, says where to write and offers to unlink", async () => {
    fixture.view = { status: "linked", qr: null, account: "…4567", actsAsOwner: true };
    await mount();
    expect(find("whatsapp-linked")!.textContent).toContain("ending …4567");
    expect(find("whatsapp-linked")!.textContent).toContain("“Message yourself”");
    expect(find("whatsapp-not-owner")).toBeNull();
    await click("whatsapp-unlink");
    expect(fixture.sent.at(-1)).toEqual({ path: "/api/whatsapp/bots/b1", method: "DELETE" });
    expect(find("whatsapp-link-button")).not.toBeNull();
  });

  it("says when the bot can't act for the owner on this server", async () => {
    fixture.view = { status: "linked", qr: null, account: null, actsAsOwner: false };
    await mount();
    expect(find("whatsapp-not-owner")!.textContent).toContain("can't act for you");
  });

  it("is not drawn for someone the routes refuse, nor for an answer it doesn't understand", async () => {
    fixture.refuse = true;
    await mount();
    expect(find("whatsapp-link")).toBeNull();
    expect(whatsappView({ status: "weird", actsAsOwner: true })).toBeNull();
    expect(whatsappView({ status: "off" })).toBeNull();
  });
});
