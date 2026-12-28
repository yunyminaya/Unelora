import type { ProviderInstance } from "./contracts.ts";

/** Stands in for a bot's engine while there is none, so an order Unelora carries out by itself still runs. What turns out
 * to need an AI is refused with `refusal`. */
export function noAiEngine(instanceId: string, refusal: Error): ProviderInstance {
  return {
    instanceId,
    driverKind: "none",
    displayName: undefined,
    enabled: true,
    models: { default: "", options: [] },
    adapter: {
      provider: "none",
      capabilities: { sessionModelSwitch: "unsupported", agentsMcp: true, localComputerMcp: true },
      sendTurn: () => Promise.reject(refusal),
      interruptTurn: async () => {},
      respondToRequest: async () => "unavailable",
      hasSession: () => false,
      stopAll: async () => {},
      onEvent: () => () => {},
    },
    snapshot: async () => ({ state: "unavailable", reason: refusal.message }),
    dispose: async () => {},
  };
}
