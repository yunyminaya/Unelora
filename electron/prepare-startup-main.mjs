import { app, dialog, session, shell } from "electron";
import { existsSync } from "node:fs";
import { offerWritableLocation } from "./mac-app-location.mjs";
import { evictStartupCacheOnce } from "./startup-cache-eviction.mjs";

/** False when this launch ends here because the app is relaunching from Applications. */
export async function prepareStartup({ t, log, hidden }) {
  const location = await offerWritableLocation({
    platform: process.platform, packaged: app.isPackaged, execPath: process.execPath, exists: existsSync, app, dialog, shell, t, log, hidden,
  });
  if (location === "moved") return false;
  await evictStartupCacheOnce({
    userData: app.getPath("userData"),
    currentVersion: app.getVersion(),
    clearCache: () => session.defaultSession.clearCache(),
    log,
  });
  return true;
}
