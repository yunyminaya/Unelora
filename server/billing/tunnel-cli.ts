// `unelora account-tunnel`: asks the account server for this installation's own Cloudflare tunnel and prints its name
// and connector token for deploy/install.sh, which keeps the token in the install's .env (mode 600) and runs cloudflared
// with it. The name is random and unguessable; reaching Unelora through it still takes a paired device.
import { accountsUrl, BillingRefused, createBillingClient } from "./client.ts";
import { loadInstallIdentity } from "./identity.ts";

export async function runAccountTunnel(dataDir: string, deps: {
  env?: NodeJS.ProcessEnv;
  fetch?: typeof fetch;
  out?: (line: string) => void;
  err?: (line: string) => void;
} = {}): Promise<number> {
  const out = deps.out ?? ((line: string) => console.log(line));
  const err = deps.err ?? ((line: string) => console.error(line));
  const client = createBillingClient({
    baseUrl: accountsUrl(deps.env),
    identity: () => loadInstallIdentity(dataDir),
    ...(deps.fetch ? { fetch: deps.fetch } : {}),
  });
  try {
    const { hostname, token } = await client.tunnel();
    out(`hostname ${hostname}`);
    out(`token ${token}`);
    return 0;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    err(error instanceof BillingRefused ? `The account server said no: ${reason}` : `The account server could not be reached: ${reason}`);
    return 1;
  }
}
