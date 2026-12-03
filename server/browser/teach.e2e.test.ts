import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { hostTimeout } from "../testing/host-timeout.ts";
import { FixtureServer } from "./cdp/testing/fixtures.ts";
import { CHROME } from "./cdp/testing/real-chrome.ts";
import { startService, type RealService } from "./testing/real-service.ts";
import { TeachRecorder } from "./teach.ts";

const suite = CHROME ? describe : describe.skip;
const FORM = `<!doctype html><title>form</title><label for="n">Customer</label><input id="n"><input type="password" aria-label="Clave" id="p">
<button id="go" onclick="document.title='gone'">Save order</button><a id="next" href="/second?token=abc123">Next</a>
<script>document.querySelector("#go").click()</script>`;

suite("teaching on real Chrome", () => {
  let fx: FixtureServer;
  let real: RealService;
  beforeAll(async () => { fx = await FixtureServer.start(); fx.page("/second", "<!doctype html><button id='done'>Done</button>"); real = await startService(); }, hostTimeout(240_000));
  afterAll(async () => { await real?.close(); await fx?.close(); });

  it("records what the person did and nothing they typed", async () => {
    const target = { session: "bot-teach", key: "bot:teach" };
    const url = fx.page("/form", FORM);
    await real.call(target, "agent_browser_open", { url });
    const profile = real.service.profile(target);
    const browser = profile.run!.browser;
    let acting = false;
    const recorder = new TeachRecorder({ pages: () => browser.pages(), onPage: (listener) => browser.onPage(listener), botActing: () => acting }, "ana");
    await recorder.start();
    const page = profile.active()!.page;
    const press = async (selector: string) => {
      const at = await real.peek<{ x: number; y: number }>(target, `(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
      for (const type of ["mousePressed", "mouseReleased"]) await page.session.send("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1 });
    };
    await press("#n");
    await page.session.send("Input.insertText", { text: "Ana Secreta" });
    await press("#p");
    await page.session.send("Input.insertText", { text: "hunter2" });
    await press("#go");
    await new Promise((resolve) => setTimeout(resolve, 300));
    acting = true;
    await press("#go");
    await new Promise((resolve) => setTimeout(resolve, 300));
    acting = false;
    await press("#next");
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    await press("#done");
    await new Promise((resolve) => setTimeout(resolve, 300));
    const { steps } = await recorder.stop();
    const origin = new URL(url).origin;
    expect(steps).toEqual([
      { kind: "open", url: `${origin}/form` },
      { kind: "fill", role: "textbox", label: "Customer" },
      { kind: "secret" },
      { kind: "click", role: "button", label: "Save order" },
      { kind: "click", role: "link", label: "Next" },
      { kind: "open", url: `${origin}/second` },
      { kind: "click", role: "button", label: "Done" },
    ]);
    expect(JSON.stringify(steps)).not.toMatch(/Ana Secreta|hunter2|abc123/);
    await press("#done");
    expect((await recorder.stop()).steps).toHaveLength(7);
  }, hostTimeout(120_000));
});
