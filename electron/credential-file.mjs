import { readSecureCredentials } from "./secure-credentials.mjs";

/** Set to "1" to save keys on Linux even without a system keyring, knowing credentials.bin is then readable by anyone who can read the file. */
export const PLAINTEXT_KEYS_ENV = "UNELORA_ALLOW_PLAINTEXT_KEYS";

/** Linux's "basic_text" backend encrypts with a key built into Chromium: what it writes is as good as plaintext. */
export function credentialKeyring({ safeStorage, platform, env }) {
  const plaintext = () => platform === "linux" && safeStorage.getSelectedStorageBackend() === "basic_text";
  const available = () => safeStorage.isAsyncEncryptionAvailable();
  return {
    plaintext,
    allowed: () => env[PLAINTEXT_KEYS_ENV] === "1",
    /** A real keyring: the bar for every store but credentials.bin, which the person may lower. */
    sealed: async () => (await available()) && !plaintext(),
  };
}

/** Chromium on Linux marks data written with its built-in key "v10"; a keyring's key writes "v11". */
const builtInKey = (platform, buffer) => platform === "linux" && Buffer.isBuffer(buffer) && buffer.subarray(0, 3).toString("latin1") === "v10";

/** credentials.bin. Reads always work, whatever wrote the file, so nobody loses a saved key; writes refuse Linux's
 * built-in key unless the person opted in, and a file it wrote moves to the system keyring once one appears. */
export function createCredentialFile({ file, fs, path, safeStorage, keyring, platform, t, log, sleep }) {
  let unreadable = false;

  const assertWritable = async () => {
    if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new Error("The operating-system credential store is unavailable");
    if (keyring.plaintext() && !keyring.allowed()) {
      throw Object.assign(new Error(t("native.credentials.noKeyring", { env: `${PLAINTEXT_KEYS_ENV}=1` })), { code: "no_keyring" });
    }
  };

  const save = async (credentials) => {
    // Writing from an unread store would drop the secrets it could not read.
    if (unreadable) throw new Error("The operating-system credential store could not be read this launch");
    await assertWritable();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const encrypted = await safeStorage.encryptStringAsync(JSON.stringify(credentials));
    const temporary = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, encrypted, { mode: 0o600 });
    fs.renameSync(temporary, file);
  };

  const load = async () => {
    let raw = null;
    const result = await readSecureCredentials({
      exists: () => fs.existsSync(file),
      isAvailable: () => safeStorage.isAsyncEncryptionAvailable(),
      readFile: () => (raw = fs.readFileSync(file)),
      decrypt: (buffer) => safeStorage.decryptStringAsync(buffer),
      sleep,
    });
    unreadable = result.status === "unavailable";
    if (unreadable) log(`credential store unreadable after retries (${result.error}); saved keys are not loaded this launch`);
    if (keyring.plaintext()) {
      log(keyring.allowed()
        ? `no system keyring: saving keys with Chromium's built-in key because ${PLAINTEXT_KEYS_ENV}=1`
        : `no system keyring: saved keys are read but new ones are refused; set ${PLAINTEXT_KEYS_ENV}=1 to save them anyway`);
    } else if (result.status === "ok" && (result.reEncrypt || builtInKey(platform, raw)) && (await keyring.sealed())) {
      try {
        await save(result.credentials);
        log("saved keys moved to the system keyring");
      } catch (error) {
        log(`saved keys not moved to the system keyring: ${error?.message ?? error}`);
      }
    }
    return result.credentials;
  };

  return { load, save, assertWritable, unreadable: () => unreadable };
}
