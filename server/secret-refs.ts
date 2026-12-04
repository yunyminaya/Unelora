import { execFile } from "node:child_process";
import { operatorEnvKey } from "./credential-env.ts";

/**
 * An instance's `environment` value may name a secret instead of holding it, so config.json keeps no key:
 *   op://<vault>/<item>/<field>     read with the 1Password CLI (`op read`), signed in on this computer
 *   vault://<mount>/<path>#<field>  a HashiCorp Vault KV v2 secret, at VAULT_ADDR with VAULT_TOKEN from the server's environment
 *   aws-sm://<secret-id>[#<key>]    an AWS Secrets Manager secret, read with the AWS CLI's own credentials; `key` picks one
 *                                   field of a JSON secret
 * Any other value is used as written.
 * Security invariant: an error names the reference, never a secret's value.
 */
export interface SecretRunners {
  run: (command: string, args: string[]) => Promise<string>;
  fetch: typeof fetch;
  env: (name: string) => string | undefined;
}

const TIMEOUT_MS = 15_000;
const MAX_SECRET_BYTES = 64 * 1024;

const defaultRunners: SecretRunners = {
  run: (command, args) => new Promise((resolve, reject) => {
    execFile(command, args, { timeout: TIMEOUT_MS, maxBuffer: MAX_SECRET_BYTES, windowsHide: true }, (error, stdout) => {
      if (error) reject(new Error((error as NodeJS.ErrnoException).code === "ENOENT" ? `${command} is not installed` : `${command} failed`));
      else resolve(stdout);
    });
  }),
  fetch: (...args) => fetch(...args),
  env: (name) => operatorEnvKey(name) ?? process.env[name],
};

export function isSecretRef(value: string): boolean {
  return /^(?:op|vault|aws-sm):\/\//.test(value);
}

function pickField(json: string, key: string): string {
  let parsed: unknown;
  try { parsed = JSON.parse(json); } catch { throw new Error(`the secret is not JSON, so it has no field "${key}"`); }
  const value = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>)[key] : undefined;
  if (typeof value !== "string") throw new Error(`the secret has no text field "${key}"`);
  return value;
}

async function resolveOne(ref: string, runners: SecretRunners): Promise<string> {
  const url = new URL(ref);
  if (url.protocol === "op:") return (await runners.run("op", ["read", "--no-newline", ref])).replace(/\r?\n$/, "");
  const key = decodeURIComponent(url.hash.slice(1));
  if (url.protocol === "aws-sm:") {
    const id = decodeURIComponent(url.host + url.pathname);
    if (!id) throw new Error(`name the secret, as aws-sm://<secret-id>`);
    const text = (await runners.run("aws", ["secretsmanager", "get-secret-value", "--secret-id", id, "--query", "SecretString", "--output", "text"])).replace(/\r?\n$/, "");
    return key ? pickField(text, key) : text;
  }
  const address = runners.env("VAULT_ADDR")?.replace(/\/+$/, "");
  const token = runners.env("VAULT_TOKEN");
  if (!address || !token) throw new Error(`set VAULT_ADDR and VAULT_TOKEN on the server to read Vault secrets`);
  const base = new URL(address);
  if (base.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(base.hostname)) throw new Error(`VAULT_ADDR must use HTTPS`);
  const path = url.pathname.replace(/^\/+/, "");
  if (!url.host || !path || !key) throw new Error(`write it as vault://<mount>/<path>#<field>`);
  const response = await runners.fetch(`${address}/v1/${encodeURIComponent(url.host)}/data/${path.split("/").map(encodeURIComponent).join("/")}`, {
    headers: { "x-vault-token": token }, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Vault answered HTTP ${response.status}`);
  const body = (await response.json()) as { data?: { data?: Record<string, unknown> } };
  const value = body.data?.data?.[key];
  if (typeof value !== "string") throw new Error(`the secret has no text field "${key}"`);
  return value;
}

/** The environment with every secret reference replaced by its value; one that cannot be read rejects naming it. */
export async function resolveSecretRefs(environment: Record<string, string>, runners: SecretRunners = defaultRunners): Promise<Record<string, string>> {
  const entries = await Promise.all(Object.entries(environment).map(async ([name, value]) => {
    if (!isSecretRef(value)) return [name, value] as const;
    try {
      return [name, await resolveOne(value, runners)] as const;
    } catch (error) {
      throw new Error(`${name} could not be read from ${value.split("#")[0]}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }));
  return Object.fromEntries(entries);
}
