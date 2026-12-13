import { randomBytes } from "node:crypto";

import { WORKSPACE_CREDENTIALS } from "./workspace-credentials.mjs";

/** server/desktop-secrets.ts reads and deletes the file this names. */
export const SERVER_SECRETS_FILE_ENV = "OMB_DESKTOP_SECRETS_FILE";

/** Every key the desktop gives its server. Security: never in the child's environment, which any process of the same
 * user can read in /proc/<pid>/environ and which a process the server starts would inherit. */
export const SERVER_SECRET_ENV = Object.freeze([
  ...WORKSPACE_CREDENTIALS.map(({ env }) => env), "COMPOSIO_API_KEY", "OMB_COMPOSIO_BROKER_TOKEN", "OMB_BOAT_SIGN_IN",
]);

const SECRET = new Set(SERVER_SECRET_ENV.map((name) => name.toUpperCase()));

/** Moves the keys out of `env` into a new 0600 file in `dir`, named by SERVER_SECRETS_FILE_ENV. A name in another
 * spelling (a Windows environment keeps a variable's own casing) is dropped, not handed over. */
export function handOffServerSecrets(env, { dir, fs, path }) {
  const next = { ...env };
  const secrets = {};
  for (const key of Object.keys(next)) {
    if (!SECRET.has(key.toUpperCase())) continue;
    if (SERVER_SECRET_ENV.includes(key) && typeof next[key] === "string") secrets[key] = next[key];
    delete next[key];
  }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `keys-${randomBytes(12).toString("hex")}.json`);
  fs.writeFileSync(file, JSON.stringify(secrets), { mode: 0o600, flag: "wx" });
  next[SERVER_SECRETS_FILE_ENV] = file;
  return { env: next, file };
}

export function dropServerSecrets(file, fs) {
  try {
    fs.rmSync(file, { force: true });
  } catch {
  }
}

/** A server that never read its file leaves it behind: removed at that server's exit and before the next one starts. */
export function clearServerSecrets({ dir, fs, path }) {
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) if (/^keys-[0-9a-f]+\.json$/.test(name)) dropServerSecrets(path.join(dir, name), fs);
}
