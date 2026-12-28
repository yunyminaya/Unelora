import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { backgroundCallArgs, finalResultLine, picturePromptLine, withPictureStreams } from "./claude-background.ts";

describe("pictures for a background call", () => {
  it("switches the call to stream-json in and out, keeping every isolating flag", () => {
    const plain = backgroundCallArgs({ model: "claude-haiku-5-5", outputFormat: "text", supports: () => true, isolated: true });
    const seeing = withPictureStreams(plain);
    const after = (flag: string) => seeing[seeing.indexOf(flag) + 1];
    expect(after("--output-format")).toBe("stream-json");
    expect(after("--input-format")).toBe("stream-json");
    expect(seeing).toContain("--verbose");
    for (const flag of ["--tools", "--no-session-persistence", "--strict-mcp-config", "--setting-sources", "--settings"]) expect(seeing).toContain(flag);
  });

  it("sends each picture before the prompt as one user message line", () => {
    const folder = mkdtempSync(join(tmpdir(), "omb-claude-picture-"));
    const jpeg = join(folder, "screen.jpg");
    writeFileSync(jpeg, Buffer.from([0xff, 0xd8, 0xff]));
    const line = picturePromptLine("¿qué ves?", [jpeg]);
    expect(line.endsWith("\n")).toBe(true);
    expect(JSON.parse(line)).toEqual({ type: "user", message: { role: "user", content: [
      { type: "image", source: { type: "base64", media_type: "image/jpeg", data: Buffer.from([0xff, 0xd8, 0xff]).toString("base64") } },
      { type: "text", text: "¿qué ves?" },
    ] } });
  });

  it("finds the final result among the streamed lines", () => {
    const out = ['{"type":"system"}', '{"type":"assistant","message":{}}', '{"type":"result","result":"Red","is_error":false}', ""].join("\n");
    expect(JSON.parse(finalResultLine(out))).toMatchObject({ type: "result", result: "Red" });
    expect(finalResultLine('{"type":"system"}\n')).toBe("");
  });
});
