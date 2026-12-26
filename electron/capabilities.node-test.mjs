import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { desktopCapabilities } = require("./capabilities.cjs");

test("a remote server's page is told this computer offers no screen, voice or local control", () => {
  const local = desktopCapabilities({ platform: "darwin", env: {}, packaged: true, localConnection: { status: "ready", enabled: true } });
  const remote = desktopCapabilities({ platform: "darwin", env: {}, packaged: true, localConnection: { status: "ready", enabled: true }, remote: true });
  assert.equal(local.remote, false);
  assert.equal(local.screenPreview.available, true);
  assert.equal(remote.remote, true);
  assert.deepEqual(remote.screenPreview, { available: false, interaction: "none", reasonCode: "remote-server" });
  assert.equal(remote.dictation.available, false);
  assert.equal(remote.dictation.reasonCode, "remote-server");
  assert.equal(remote.localComputer.available, false);
  assert.equal(remote.localComputer.enabled, false);
  assert.equal(remote.localComputer.reasonCode, "remote-server");
  assert.equal(remote.host.platform, "darwin");
  assert.equal(remote.host.homeDir, "");
  assert.notEqual(local.host.homeDir, "");
});

test("a remote server's page the person allowed the microphone hears through this computer, and gets nothing else", () => {
  const at = (platform) => desktopCapabilities({ platform, arch: "x64", env: {}, packaged: true, localConnection: { status: "ready", enabled: true }, remote: true, hears: true });
  assert.deepEqual(at("darwin").dictation, { available: true, engine: "apple-speech", onDevice: true });
  assert.deepEqual(at("win32").dictation, { available: true, engine: "windows-speech", onDevice: true });
  assert.deepEqual(at("linux").dictation, { available: true, engine: "linux-speech", onDevice: true });
  assert.equal(at("darwin").screenPreview.available, false);
  assert.equal(at("darwin").localComputer.available, false);
});
