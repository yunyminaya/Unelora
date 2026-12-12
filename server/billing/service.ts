// Billing for this installation: its identity, the account server's client and the hourly licence sync, made together
// so server/index.ts wires them with one call.
import { serverVersion } from "../environment.ts";
import { accountsUrl, createBillingClient, type BillingClient } from "./client.ts";
import { billingIdentityExists, loadInstallIdentity, type InstallIdentity } from "./identity.ts";
import { keepLicence, startLicenceTimer, type LicenceSync } from "./licence.ts";

export interface BillingService {
  client: BillingClient;
  /** Fetches the licence now and keeps it when it is new. */
  syncLicence(): Promise<LicenceSync>;
  start(): void;
  stop(): void;
}

export function createBillingService(options: {
  dataDir: string;
  env?: NodeJS.ProcessEnv;
  /** license.key changed: the licence is read again. */
  licenceWritten(): void;
  fetch?: typeof fetch;
  log?(line: string): void;
  intervalMs?: number;
}): BillingService {
  let identity: InstallIdentity | null = null;
  const client = createBillingClient({
    baseUrl: accountsUrl(options.env),
    identity: () => (identity ??= loadInstallIdentity(options.dataDir)),
    version: serverVersion(),
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
  const syncLicence = async () => {
    const result = await keepLicence(options.dataDir, await client.licence());
    if (result === "written") options.licenceWritten();
    return result;
  };
  let timer: ReturnType<typeof startLicenceTimer> | null = null;
  return {
    client,
    syncLicence,
    start() {
      timer ??= startLicenceTimer({ sync: syncLicence, wanted: () => billingIdentityExists(options.dataDir), ...(options.log ? { log: options.log } : {}), ...(options.intervalMs ? { intervalMs: options.intervalMs } : {}) });
    },
    stop() {
      timer?.stop();
      timer = null;
    },
  };
}
