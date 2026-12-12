// Must stay the server's first import: on a Cloud home the secret pipe is read and closed, and the desktop app's key file
// read and deleted, before any other module loads, so no process the server starts can inherit either.
import { takeCloudSecrets } from "./cloud-secrets.ts";
import { takeDesktopSecrets } from "./desktop-secrets.ts";

export const BOOT_CLOUD_SECRETS: Readonly<Record<string, string>> = takeCloudSecrets();
takeDesktopSecrets();
