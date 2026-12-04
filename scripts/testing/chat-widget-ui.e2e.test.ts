import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer, runControlOmb, type VerificationServer } from "../control-omb.ts";
import { openHeadlessChrome, type HeadlessPage } from "./headless-chrome.ts";
import { fixtureApi, mountPreview, type MountedPreview } from "./preview-fixture.ts";
import { NOTICES } from "../../src/lib/notices.ts";

const enabled = process.env.OMB_UI_E2E === "1";
if (!enabled) console.log("skipping chat interactive views: set OMB_UI_E2E=1 for isolated browser qualification");

const widget = `<button id="pick" style="width:200px;height:40px" onclick="unelora.reply('Elegí: azul')">Azul</button><p id="probe">…</p>
<script>
const seen = [];
try { void parent.document.title; seen.push("parent:open"); } catch { seen.push("parent:blocked"); }
try { void localStorage.length; seen.push("storage:open"); } catch { seen.push("storage:blocked"); }
try { void document.cookie; seen.push("cookie:" + (document.cookie === "" ? "empty" : "open")); } catch { seen.push("cookie:blocked"); }
fetch("https://example.com/").then(() => seen.push("fetch:open"), () => seen.push("fetch:blocked")).finally(() => { document.getElementById("probe").textContent = seen.join(" "); unelora.reply(seen.join(" ")); });
</script>`;
const reply = `Elige un color:\n\n\`\`\`unelora-ui\n${widget}\n\`\`\``;

(enabled ? it : it.skip)("runs a bot's interactive view sealed in the chat, and its answer only fills the message box", async () => {
  let fixture: VerificationServer | undefined;
  let preview: MountedPreview | undefined;
  let page: HeadlessPage | undefined;
  try {
    fixture = await launchVerificationServer({ ...process.env, FAKE_CLAUDE_REPLIES: JSON.stringify([reply]) });
    const api = fixtureApi(fixture.info.url);
    await api("PATCH", "/api/config", { language: "en" });
    const { bots } = await api("GET", "/api/bots");
    for (const bot of bots.filter((bot: { defaultBot?: unknown }) => bot.defaultBot)) await api("PATCH", `/api/bots/${bot.id}`, { welcomed: true });
    const created = await runControlOmb(["new-bot", "--name", "Pepper", "--url", fixture.info.url]) as { bot: { id: string; activeTaskId: string } };
    preview = await mountPreview(fixture, { entry: "/scripts/testing/threads-preview.tsx", route: "/__chat-widget.html", title: "Isolated chat widget", logLevel: "warn" });
    const profile = join(fixture.info.dataDir, "chrome");
    mkdirSync(profile, { recursive: true });
    page = await openHeadlessChrome(profile);
    await page.send("Page.enable");
    await page.send("Runtime.enable");
    await page.send("Emulation.setDeviceMetricsOverride", { width: 1100, height: 900, deviceScaleFactor: 1, mobile: false });
    await page.send("Page.addScriptToEvaluateOnNewDocument", { source: `try { for (const notice of ${JSON.stringify(NOTICES)}) localStorage.setItem(notice, "1"); } catch {}` });
    await page.send("Page.navigate", { url: preview.previewUrl });
    const box = `document.querySelector('textarea[aria-label="Message Pepper"]')`;
    await page.until(`Boolean(${box})`, 120_000);
    await page.evaluate(`${box}.focus()`);
    await page.send("Input.insertText", { text: "Show me a color picker" });
    for (const type of ["keyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await runControlOmb(["wait", "--bot", created.bot.id, "--task", created.bot.activeTaskId, "--timeout", "60", "--url", fixture.info.url]);
    await page.until(`Boolean(document.querySelector('[data-chat-widget] iframe'))`, 30_000);
    expect(await page.evaluate(`document.querySelector('[data-chat-widget] iframe').getAttribute('sandbox')`)).toBe("allow-scripts");
    await page.until(`${box}.value.includes("fetch:")`, 10_000);
    expect(await page.evaluate(`${box}.value`)).toBe("parent:blocked storage:blocked cookie:blocked fetch:blocked");

    const point = await page.evaluate(`(() => { const r = document.querySelector('[data-chat-widget] iframe').getBoundingClientRect(); return { x: r.left + 8 + 100, y: r.top + 8 + 20 }; })()`);
    for (const type of ["mousePressed", "mouseReleased"]) await page.send("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 });
    await page.until(`${box}.value.endsWith("Elegí: azul")`, 10_000);
    await page.until(`document.querySelector('[data-chat-widget]').textContent.includes("Added to your message")`, 5_000);
    const { messages } = await api("GET", `/api/bots/${created.bot.id}/tasks/${created.bot.activeTaskId}/messages`).catch(() => ({ messages: null }));
    if (Array.isArray(messages)) expect(messages.filter((m: { role: string; text?: string }) => m.role === "user" && m.text?.includes("Elegí"))).toEqual([]);
  } finally {
    page?.close();
    await preview?.close();
    await fixture?.close();
  }
}, 240_000);
