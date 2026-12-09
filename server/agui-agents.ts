import { randomUUID } from "node:crypto";
import { z } from "zod";

import type { AppConfig } from "./config.ts";
import { persistableInstanceConfigs } from "./config.ts";
import { AguiDriver } from "./drivers/agui.ts";

export const addAguiAgentSchema = z.object({
  displayName: z.string().trim().min(1).max(80),
  url: z.string().trim().min(1).max(2_000),
  token: z.string().trim().max(4_000).optional(),
});

/** A new AG-UI instance from what a person typed in Settings; throws with a message they can act on. */
export function newAguiAgent(cfg: AppConfig, body: z.infer<typeof addAguiAgentSchema>) {
  const { url } = AguiDriver.decodeConfig({ url: body.url });
  const instances = persistableInstanceConfigs(cfg);
  const instanceId = `agui-${randomUUID()}`;
  instances[instanceId] = {
    driver: "agui",
    displayName: body.displayName,
    config: { url },
    ...(body.token ? { environment: { AGUI_TOKEN: body.token } } : {}),
  };
  return { instanceId, instances };
}
