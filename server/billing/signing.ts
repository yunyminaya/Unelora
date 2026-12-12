// The account server's request signature: Ed25519 over "<METHOD>\n<path with query>\n<time>\n<b64u SHA-256 of the body>".
import { createHash } from "node:crypto";

import { signText } from "../../connector/src/signed.ts";
import type { InstallIdentity } from "./identity.ts";

export const INSTALL_HEADER = "x-unelora-install";
export const TIME_HEADER = "x-unelora-time";
export const SIGNATURE_HEADER = "x-unelora-signature";

export function bodyDigest(body: string | Uint8Array): string {
  return createHash("sha256").update(body).digest("base64url");
}

export function signedText(method: string, pathWithQuery: string, time: number, body: string | Uint8Array): string {
  return `${method.toUpperCase()}\n${pathWithQuery}\n${time}\n${bodyDigest(body)}`;
}

export function signedHeaders(identity: InstallIdentity, method: string, pathWithQuery: string, body: string | Uint8Array, time: number): Record<string, string> {
  return {
    [INSTALL_HEADER]: identity.installId,
    [TIME_HEADER]: String(time),
    [SIGNATURE_HEADER]: signText(identity.privateKey, signedText(method, pathWithQuery, time, body)),
  };
}
