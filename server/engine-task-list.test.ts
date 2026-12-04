import { describe, expect, it } from "vitest";
import { isTaskListTool, openSteps } from "./engine-task-list.ts";

describe("engine task lists", () => {
  it("reads the steps left in Claude's TodoWrite and Codex's plan", () => {
    expect(openSteps(JSON.stringify({ todos: [{ content: "buscar", status: "completed" }, { content: "editar", status: "in_progress" }, { content: "subir", status: "pending" }] }))).toEqual(["editar", "subir"]);
    expect(openSteps({ plan: [{ step: "a", status: "completed" }, { step: "b", status: "inProgress" }] })).toEqual(["b"]);
    expect(openSteps({ todos: [{ content: "a", status: "completed" }] })).toEqual([]);
    expect(openSteps("{cut")).toBeNull();
    expect(openSteps({})).toBeNull();
  });

  it("knows only the engines' own list tools", () => {
    expect(["TodoWrite", "update_plan"].map(isTaskListTool)).toEqual([true, true]);
    expect(["Bash", "todo", undefined].map(isTaskListTool)).toEqual([false, false, false]);
  });
});
