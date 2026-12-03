import assert from "node:assert/strict";
import test from "node:test";
import { offerWritableLocation, updatesBlockedByLocation } from "./mac-app-location.mjs";

const TRANSLOCATED = "/private/var/folders/x/T/AppTranslocation/1/d/Unelora.app/Contents/MacOS/Unelora";
const t = (key) => key;

function harness({ execPath = TRANSLOCATED, installed = false, response = 0, move = () => true, hidden = false, packaged = true, platform = "darwin" } = {}) {
  const calls = { shown: [], moved: 0, revealed: [], logged: [] };
  return { calls, run: () => offerWritableLocation({
    platform, packaged, hidden, execPath, t,
    exists: (path) => installed && path === "/Applications/Unelora.app",
    dialog: { showMessageBox: async (options) => { calls.shown.push(options); return { response }; } },
    app: { moveToApplicationsFolder: (options) => { calls.moved += 1; calls.conflict = options?.conflictHandler?.("exists"); return move(); } },
    shell: { showItemInFolder: (path) => calls.revealed.push(path) },
    log: (line) => calls.logged.push(line),
  }) };
}

test("only a translocated copy or one on a mounted disk blocks updates", () => {
  assert.equal(updatesBlockedByLocation(TRANSLOCATED), true);
  assert.equal(updatesBlockedByLocation("/Volumes/Unelora 0.1.195/Unelora.app/Contents/MacOS/Unelora"), true);
  assert.equal(updatesBlockedByLocation("/Applications/Unelora.app/Contents/MacOS/Unelora"), false);
  assert.equal(updatesBlockedByLocation("/Users/a/Applications/Unelora.app/Contents/MacOS/Unelora"), false);
});

test("asks first, then moves to Applications", async () => {
  const h = harness();
  assert.equal(await h.run(), "moved");
  assert.equal(h.calls.shown.length, 1);
  assert.equal(h.calls.moved, 1);
  assert.equal(h.calls.conflict, false, "never replaces a copy that appeared meanwhile");
});

test("a refused move changes nothing and lets the app start", async () => {
  const h = harness({ response: 1 });
  assert.equal(await h.run(), "declined");
  assert.equal(h.calls.moved, 0);
});

test("a copy already in Applications is shown in Finder, never moved over itself", async () => {
  const h = harness({ installed: true });
  assert.equal(await h.run(), "shown");
  assert.equal(h.calls.moved, 0);
  assert.deepEqual(h.calls.revealed, ["/Applications/Unelora.app"]);
});

test("a failed move is logged and lets the app start", async () => {
  const h = harness({ move: () => { throw new Error("no copy"); } });
  assert.equal(await h.run(), "failed");
  assert.match(h.calls.logged.join(), /no copy/);
});

test("a cancelled administrator prompt lets the app start", async () => {
  assert.equal(await harness({ move: () => false }).run(), "declined");
});

test("asks nothing when hidden, in development, elsewhere or where updates work", async () => {
  for (const given of [{ hidden: true }, { packaged: false }, { platform: "win32" }, { execPath: "/Applications/Unelora.app/Contents/MacOS/Unelora" }]) {
    const h = harness(given);
    assert.equal(await h.run(), "fine");
    assert.equal(h.calls.shown.length, 0);
  }
});
