import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { WORKSPACE_CREDENTIAL_ENV } from "../server/credential-env.ts";
import { DESKTOP_SECRETS_FILE_ENV, takeDesktopSecrets } from "../server/desktop-secrets.ts";
import { clearServerSecrets, handOffServerSecrets, SERVER_SECRET_ENV, SERVER_SECRETS_FILE_ENV } from "./server-secrets.mjs";

const roots = [];
const handoff = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "server-keys-"));
  roots.push(root);
  return { dir: path.join(root, "server-keys"), fs, path };
};
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

describe("the keys the desktop hands its server", () => {
  it("leave the child's environment for a 0600 file the server reads once and deletes", () => {
    const place = handoff();
    const { env, file } = handOffServerSecrets({ PATH: "/bin", OMB_OPENAI_API_KEY: "sk-1", COMPOSIO_API_KEY: "ak_1", OMB_BOAT_SIGN_IN: "" }, place);
    expect(env).toEqual({ PATH: "/bin", [SERVER_SECRETS_FILE_ENV]: file });
    if (process.platform !== "win32") expect(fs.statSync(file).mode & 0o777).toBe(0o600);

    const server = { ...env };
    expect(takeDesktopSecrets(server).sort()).toEqual(["COMPOSIO_API_KEY", "OMB_BOAT_SIGN_IN", "OMB_OPENAI_API_KEY"]);
    expect(server).toEqual({ PATH: "/bin", OMB_OPENAI_API_KEY: "sk-1", COMPOSIO_API_KEY: "ak_1", OMB_BOAT_SIGN_IN: "" });
    expect(fs.existsSync(file)).toBe(false);
  });

  it("drops another spelling of a key instead of passing it on", () => {
    const { env } = handOffServerSecrets({ openai_compat_api_key: "x", OPENAI_COMPAT_API_KEY: "y" }, handoff());
    expect(Object.keys(env)).toEqual([SERVER_SECRETS_FILE_ENV]);
  });

  it("names only keys every engine spawn already strips", () => {
    expect(SERVER_SECRET_ENV.filter((name) => !WORKSPACE_CREDENTIAL_ENV.includes(name))).toEqual([]);
  });

  it("takes only key names from the file, and refuses one it cannot read", () => {
    const place = handoff();
    fs.mkdirSync(place.dir, { recursive: true });
    const file = path.join(place.dir, "keys-ab.json");
    fs.writeFileSync(file, JSON.stringify({ OMB_OPENAI_API_KEY: "sk", NODE_OPTIONS: "--require /tmp/x.js" }));
    const server = { [DESKTOP_SECRETS_FILE_ENV]: file };
    takeDesktopSecrets(server);
    expect(server).toEqual({ OMB_OPENAI_API_KEY: "sk" });
    expect(() => takeDesktopSecrets({ [DESKTOP_SECRETS_FILE_ENV]: file })).toThrow(/could not be read/);
    expect(() => takeDesktopSecrets({ [DESKTOP_SECRETS_FILE_ENV]: "keys.json" })).toThrow(/absolute path/);
  });

  it("clears a file a server never read before the next one starts", () => {
    const place = handoff();
    const { file } = handOffServerSecrets({ OMB_OPENAI_API_KEY: "sk" }, place);
    fs.writeFileSync(path.join(place.dir, "other.txt"), "kept");
    clearServerSecrets(place);
    expect(fs.existsSync(file)).toBe(false);
    expect(fs.readdirSync(place.dir)).toEqual(["other.txt"]);
  });
});
