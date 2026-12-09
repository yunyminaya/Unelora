import { describe, expect, it } from "vitest";

import { addAguiAgentSchema, newAguiAgent } from "./agui-agents.ts";

describe("newAguiAgent", () => {
  it("adds an AG-UI instance with its address, and the token only in its environment", () => {
    const { instanceId, instances } = newAguiAgent({}, addAguiAgentSchema.parse({ displayName: "Mi agente", url: "https://agent.example.com/agui", token: "tok" }));
    expect(instanceId).toMatch(/^agui-/);
    expect(instances[instanceId]).toEqual({
      driver: "agui", displayName: "Mi agente", config: { url: "https://agent.example.com/agui" }, environment: { AGUI_TOKEN: "tok" },
    });
  });

  it("leaves the environment out when there is no token", () => {
    const { instanceId, instances } = newAguiAgent({}, addAguiAgentSchema.parse({ displayName: "A", url: "http://localhost:8000/agui" }));
    expect(instances[instanceId]?.environment).toBeUndefined();
  });

  it("refuses plain http away from this computer and a token inside the address", () => {
    expect(() => newAguiAgent({}, { displayName: "A", url: "http://agent.example.com/agui" })).toThrow(/HTTPS/);
    expect(() => newAguiAgent({}, { displayName: "A", url: "https://user:pw@agent.example.com/agui" })).toThrow(/AGUI_TOKEN/);
  });
});
