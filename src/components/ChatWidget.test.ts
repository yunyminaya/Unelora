import { describe, expect, it } from "vitest";
import { readWidgetMessage, widgetDocument, WIDGET_CSP, WIDGET_REPLY_MAX } from "./ChatWidget";

describe("chat interactive views", () => {
  it("seals the frame: no network, no forms, no base, scripts only inline", () => {
    expect(WIDGET_CSP).toContain("default-src 'none'");
    expect(WIDGET_CSP).toContain("form-action 'none'");
    expect(WIDGET_CSP).toContain("base-uri 'none'");
    expect(WIDGET_CSP).not.toMatch(/connect-src|https?:|\*/);
    const doc = widgetDocument("<button>Hi</button>", false);
    expect(doc.indexOf("Content-Security-Policy")).toBeLessThan(doc.indexOf("<button>"));
    expect(doc.indexOf("unelora.reply") >= 0 || doc.includes("window.unelora")).toBe(true);
  });

  it("reads only its own messages, clamps height and caps a reply", () => {
    expect(readWidgetMessage({ kind: "reply", text: "x" })).toBeNull();
    expect(readWidgetMessage("reply")).toBeNull();
    expect(readWidgetMessage({ unelora: 1, kind: "send", text: "x" })).toBeNull();
    expect(readWidgetMessage({ unelora: 1, kind: "reply", text: "   " })).toBeNull();
    expect(readWidgetMessage({ unelora: 1, kind: "height", value: 99_999 })).toEqual({ kind: "height", value: 720 });
    expect(readWidgetMessage({ unelora: 1, kind: "height", value: Number.NaN })).toBeNull();
    const long = readWidgetMessage({ unelora: 1, kind: "reply", text: "a".repeat(WIDGET_REPLY_MAX + 50) });
    expect(long).toEqual({ kind: "reply", text: "a".repeat(WIDGET_REPLY_MAX) });
  });
});
