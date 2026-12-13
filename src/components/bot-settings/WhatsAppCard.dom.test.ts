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
      if (path.endsWith("/audience")) {
        const body = JSON.parse(init.body!) as { mode: string; customers: string[]; never: string[]; note: string };
        const digits = (list: string[]) => list.map((one) => one.replace(/\D/g, ""));
        fixture.view = { ...fixture.view, audience: { ...(fixture.view!.audience as object), mode: body.mode, customers: digits(body.customers), never: digits(body.never), note: body.note } };
        return fixture.view;
      }
      if (path.endsWith("/pending")) {
        const audience = fixture.view!.audience as { customers: string[]; pending: Array<{ chat: string; number: string }> };
        const one = audience.pending.find((row) => row.chat === JSON.parse(init.body!).chat)!;
        fixture.view = { ...fixture.view, audience: { ...audience, customers: [...audience.customers, one.number], pending: audience.pending.filter((row) => row !== one) } };
        return fixture.view;
      }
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
  Object.assign(fixture, { view: { status: "off", qr: null, account: null }, sent: [], refuse: false });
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
    fixture.view = { status: "linked", qr: null, account: "…4567" };
    await mount();
    expect(find("whatsapp-linked")!.textContent).toContain("ending …4567");
    expect(find("whatsapp-linked")!.textContent).toContain("answers whoever writes to this number");
    await click("whatsapp-unlink");
    expect(fixture.sent.at(-1)).toEqual({ path: "/api/whatsapp/bots/b1", method: "DELETE" });
    expect(find("whatsapp-link-button")).not.toBeNull();
  });

  it("once linked, explains why it starts on the customer list and saves the lists the owner writes", async () => {
    fixture.view = { status: "linked", qr: null, account: "…4567", audience: { mode: "list", customers: ["18095551234"], never: [], note: "", pending: [] } };
    await mount();
    expect(find("whatsapp-linked")!.textContent).toContain("answers the customers on your list");
    expect(find("whatsapp-audience-why")!.textContent).toContain("doesn't tell Unelora which numbers are saved in your contacts");
    expect((find("whatsapp-customers") as HTMLTextAreaElement).value).toBe("+18095551234");
    const never = find("whatsapp-never") as HTMLTextAreaElement;
    flushSync(() => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(never, "+1 809 555 0000"); never.dispatchEvent(new Event("input", { bubbles: true })); });
    await click("whatsapp-audience-save");
    expect(fixture.sent.at(-1)).toEqual({ path: "/api/whatsapp/bots/b1/audience", method: "PUT", body: { mode: "list", customers: ["+18095551234"], never: ["+1 809 555 0000"], note: "" } });
    expect((find("whatsapp-never") as HTMLTextAreaElement).value).toBe("+18095550000");
    expect(find("whatsapp-audience")!.textContent).toContain("Saved.");
  });

  it("switches to answering everyone, which hides the customer list but keeps the never-answer list", async () => {
    fixture.view = { status: "linked", qr: null, account: "…4567", audience: { mode: "list", customers: [], never: [], note: "", pending: [] } };
    await mount();
    const everyone = [...find("whatsapp-audience")!.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((one) => one.textContent === "Everyone who writes")!;
    flushSync(() => everyone.click());
    await settle();
    expect(find("whatsapp-customers")).toBeNull();
    expect(find("whatsapp-never")).not.toBeNull();
    await click("whatsapp-audience-save");
    expect(fixture.sent.at(-1)!.body).toMatchObject({ mode: "everyone" });
  });

  it("lists the numbers that wrote unanswered, and marks one as a customer", async () => {
    fixture.view = { status: "linked", qr: null, account: "…4567", audience: { mode: "list", customers: [], never: [], note: "", pending: [{ chat: "18095551234@s.whatsapp.net", number: "18095551234", at: 1, count: 2, preview: "¿Tienen envío?" }] } };
    await mount();
    expect(find("whatsapp-pending")!.textContent).toContain("+18095551234 · 2");
    expect(find("whatsapp-pending")!.textContent).toContain("¿Tienen envío?");
    await click("whatsapp-pending-customer");
    expect(fixture.sent.at(-1)).toEqual({ path: "/api/whatsapp/bots/b1/pending", method: "POST", body: { chat: "18095551234@s.whatsapp.net", action: "customer" } });
    expect(find("whatsapp-pending")).toBeNull();
    expect((find("whatsapp-customers") as HTMLTextAreaElement).value).toBe("+18095551234");
  });

  it("is not drawn for someone the routes refuse, nor for an answer it doesn't understand", async () => {
    fixture.refuse = true;
    await mount();
    expect(find("whatsapp-link")).toBeNull();
    expect(whatsappView({ status: "weird" })).toBeNull();
    expect(whatsappView(null)).toBeNull();
  });
});
