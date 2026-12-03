import { publicMcpUrl } from "../mcp-public-url.ts";

const TIMEOUT_MS = 15_000;

export interface SiteProbeDeps {
  isPublic?(url: string): Promise<boolean>;
  fetch?: typeof fetch;
}

/** Whether a public site answers: null when that cannot be told, as with this computer offline. Security: only an https
 * address on the public internet is asked, no redirect is followed and nothing of the page is read. */
export async function probeSite(url: string, deps: SiteProbeDeps = {}): Promise<boolean | null> {
  if (!await (deps.isPublic ?? publicMcpUrl)(url)) return null;
  try {
    const answer = await (deps.fetch ?? fetch)(url, { redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS), headers: { "cache-control": "no-cache" } });
    await answer.body?.cancel();
    return answer.status < 500;
  } catch {
    return false;
  }
}
