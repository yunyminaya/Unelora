import { describe, expect, it, vi } from "vitest";

import { createCredentialFile, credentialKeyring, PLAINTEXT_KEYS_ENV } from "./credential-file.mjs";

const FILE = "/data/credentials.bin";

function setup({ backend = "gnome_libsecret", platform = "linux", env = {}, stored, prefix = "v11", shouldReEncrypt = false } = {}) {
  const files = new Map();
  if (stored) files.set(FILE, Buffer.from(`${prefix}${JSON.stringify(stored)}`));
  const safeStorage = {
    isAsyncEncryptionAvailable: async () => true,
    getSelectedStorageBackend: () => backend,
    encryptStringAsync: vi.fn(async (text) => Buffer.from(`${backend === "basic_text" ? "v10" : "v11"}${text}`)),
    decryptStringAsync: async (buffer) => ({ shouldReEncrypt, result: buffer.subarray(3).toString() }),
  };
  const fs = {
    existsSync: (file) => files.has(file),
    readFileSync: (file) => files.get(file),
    mkdirSync: () => {},
    writeFileSync: (file, data) => files.set(file, Buffer.from(data)),
    renameSync: (from, to) => { files.set(to, files.get(from)); files.delete(from); },
  };
  const log = vi.fn();
  const keyring = credentialKeyring({ safeStorage, platform, env });
  const credentialFile = createCredentialFile({
    file: FILE, fs, path: { dirname: () => "/data" }, safeStorage, keyring, platform,
    t: (key, params) => `${key} ${params?.env ?? ""}`, log, sleep: async () => {},
  });
  return { credentialFile, files, safeStorage, log, keyring, written: () => files.get(FILE)?.toString() };
}

describe("credentials.bin without a system keyring", () => {
  it("refuses to save keys with Linux's built-in key and says how to opt in", async () => {
    const { credentialFile, written } = setup({ backend: "basic_text" });
    await credentialFile.load();
    await expect(credentialFile.save({ openaiApiKey: "sk-1" })).rejects.toMatchObject({ code: "no_keyring", message: expect.stringContaining(`${PLAINTEXT_KEYS_ENV}=1`) });
    await expect(credentialFile.assertWritable()).rejects.toMatchObject({ code: "no_keyring" });
    expect(written()).toBeUndefined();
  });

  it("still reads keys an older version saved that way, and leaves the file as it is", async () => {
    const { credentialFile, safeStorage, log } = setup({ backend: "basic_text", stored: { openaiApiKey: "sk-old" }, prefix: "v10" });
    await expect(credentialFile.load()).resolves.toEqual({ openaiApiKey: "sk-old" });
    expect(credentialFile.unreadable()).toBe(false);
    expect(safeStorage.encryptStringAsync).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.stringContaining("new ones are refused"));
  });

  it("saves them when the person opted in", async () => {
    const { credentialFile, written } = setup({ backend: "basic_text", env: { [PLAINTEXT_KEYS_ENV]: "1" } });
    await credentialFile.load();
    await credentialFile.save({ openaiApiKey: "sk-1" });
    expect(written()).toBe(`v10${JSON.stringify({ openaiApiKey: "sk-1" })}`);
  });

  it("moves a file the built-in key wrote to the system keyring once there is one", async () => {
    const { credentialFile, written, log } = setup({ stored: { openaiApiKey: "sk-old" }, prefix: "v10" });
    await expect(credentialFile.load()).resolves.toEqual({ openaiApiKey: "sk-old" });
    expect(written()).toBe(`v11${JSON.stringify({ openaiApiKey: "sk-old" })}`);
    expect(log).toHaveBeenCalledWith("saved keys moved to the system keyring");
  });

  it("re-encrypts when the store says the key changed, and leaves a current file alone", async () => {
    const moved = setup({ stored: { a: "1" }, shouldReEncrypt: true });
    await moved.credentialFile.load();
    expect(moved.safeStorage.encryptStringAsync).toHaveBeenCalledTimes(1);
    const current = setup({ stored: { a: "1" } });
    await current.credentialFile.load();
    expect(current.safeStorage.encryptStringAsync).not.toHaveBeenCalled();
  });

  it("only treats Linux's basic_text as having no keyring", async () => {
    expect(setup({ backend: "basic_text", platform: "darwin" }).keyring.plaintext()).toBe(false);
    expect(setup({ backend: "kwallet5" }).keyring.plaintext()).toBe(false);
    await expect(setup({ backend: "basic_text" }).keyring.sealed()).resolves.toBe(false);
    await expect(setup({ backend: "basic_text", env: { [PLAINTEXT_KEYS_ENV]: "1" } }).keyring.sealed()).resolves.toBe(false);
  });

  it("never writes over a store it could not read", async () => {
    const { credentialFile, safeStorage } = setup({ stored: { a: "1" } });
    safeStorage.decryptStringAsync = async () => { throw new Error("locked"); };
    await credentialFile.load();
    expect(credentialFile.unreadable()).toBe(true);
    await expect(credentialFile.save({})).rejects.toThrow(/could not be read/);
  });
});
