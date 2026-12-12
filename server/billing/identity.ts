// This installation's billing identity: a random install id and an Ed25519 key pair, made once and kept sealed in the data
// folder under a key of its own, like the Vault's. Security: the private key is never logged, never backed up or exported
// (workspace-backup-policy.ts), and leaves this process only as signatures on requests to the account server.
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

import { generateKeyPair, isPublicKey, publicKeyOf } from "../../connector/src/signed.ts";
import { writeFileAtomic } from "../atomic.ts";
import { decryptBrowserState, encryptBrowserState } from "../browser-sites.ts";

export const BILLING_IDENTITY_FILE = "billing-identity.json.enc";
export const BILLING_KEY_FILE = "billing-key";

export interface InstallIdentity {
  installId: string;
  /** Raw 32 bytes, base64url: what the account server is told. */
  publicKey: string;
  /** PKCS #8 DER, base64url. A secret. */
  privateKey: string;
}

const identitySchema = z.object({
  version: z.literal(1),
  installId: z.uuid(),
  privateKey: z.string().min(1),
});

function readKey(file: string): string | null {
  try {
    const key = readFileSync(file, "utf8").trim();
    return /^[0-9a-f]{64}$/u.test(key) ? key : null;
  } catch {
    return null;
  }
}

function open(file: string, key: string): InstallIdentity {
  const parsed = identitySchema.parse(JSON.parse(decryptBrowserState(readFileSync(file), key)));
  const publicKey = publicKeyOf(parsed.privateKey);
  if (!isPublicKey(publicKey)) throw new Error("the billing identity holds no usable key");
  return { installId: parsed.installId, publicKey, privateKey: parsed.privateKey };
}

export function billingIdentityExists(dataDir: string): boolean {
  return existsSync(join(dataDir, BILLING_IDENTITY_FILE));
}

/** The identity, made on first use. A sealed file that can't be opened is an error, never replaced: a new identity would
 * lose the plan the account server holds for the old one. */
export function loadInstallIdentity(dataDir: string): InstallIdentity {
  const file = join(dataDir, BILLING_IDENTITY_FILE);
  const keyFile = join(dataDir, BILLING_KEY_FILE);
  if (existsSync(file)) {
    const key = readKey(keyFile);
    if (!key) throw new Error(`${BILLING_KEY_FILE} is missing or unreadable, so this installation's billing identity can't be opened`);
    return open(file, key);
  }
  mkdirSync(dataDir, { recursive: true });
  const key = readKey(keyFile) ?? randomBytes(32).toString("hex");
  writeFileAtomic(keyFile, `${key}\n`, { mode: 0o600 });
  const pair = generateKeyPair();
  const identity: InstallIdentity = { installId: randomUUID(), publicKey: pair.publicKey, privateKey: pair.privateKey };
  writeFileAtomic(file, encryptBrowserState(JSON.stringify({ version: 1, installId: identity.installId, privateKey: identity.privateKey }), key), { mode: 0o600 });
  return identity;
}
