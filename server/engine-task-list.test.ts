import { describe, expect, it } from "vitest";
import { isTaskListTool, openSteps } from "./engine-task-list.ts";

describe("engine task lists", () => {
  it("reads the steps left in a step's checklist", () => {
    expect(openSteps("- [x] buscar\n- [~] editar\n- [ ] subir")).toEqual(["editar", "subir"]);
    expect(openSteps(JSON.stringify("- [x] a\n- [~] b"))).toEqual(["b"]);
    expect(openSteps("- [x] a\n- [x] b")).toEqual([]);
    expect(openSteps("no list here")).toBeNull();
    expect(openSteps({ todos: [] })).toBeNull();
  });

  it("knows only the engines' own list tools", () => {
    expect(["TodoWrite", "update_plan"].map(isTaskListTool)).toEqual([true, true]);
    expect(["Bash", "todo", undefined].map(isTaskListTool)).toEqual([false, false, false]);
  });
});
