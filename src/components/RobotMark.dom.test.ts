// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";

import { VELA_COLORS, type VelaState } from "@/lib/mascot";
import { FACE_ONLY_BELOW, RobotMark, nearestRobotColor, type RobotMarkProps } from "./RobotMark";

const mount = () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const show = async (props: Partial<RobotMarkProps>) => {
    flushSync(() => root.render(createElement(RobotMark, { color: "blue", ...props })));
    await new Promise((resolve) => setTimeout(resolve));
    flushSync(() => {});
    return host;
  };
  return show;
};

it("runs the light round the loop only while the agent is active", async () => {
  const show = mount();
  const runs = async (state: VelaState, animated?: boolean) => (await show({ state, animated })).querySelector("animate") !== null;
  expect(await runs("working")).toBe(true);
  expect(await runs("idle")).toBe(false);
  expect(await runs("sleeping", true)).toBe(false);
  expect(await runs("working", false)).toBe(false);
});

it("has a picture of every colour at both crops", async () => {
  const show = mount();
  for (const color of Object.keys(VELA_COLORS) as RobotMarkProps["color"][]) {
    for (const size of [FACE_ONLY_BELOW - 1, FACE_ONLY_BELOW]) {
      const host = await show({ color, size });
      expect(host.querySelector("image")?.getAttribute("href"), `${color} ${size}`).toBeTruthy();
      expect(host.querySelector("svg")?.getAttribute("data-robot")).toBe(size < FACE_ONLY_BELOW ? "face" : "full");
    }
  }
});

it("wears the pictured colour nearest to a custom one", () => {
  expect(nearestRobotColor("#377FE5")).toBe("blue");
  expect(nearestRobotColor("#D04A50")).toBe("red");
});
