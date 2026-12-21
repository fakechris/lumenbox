import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const { bundleIdentity, bundleRoot, loginItemIdentityNotice } = createRequire(import.meta.url)("../../electron/code-identity.cjs") as {
  bundleIdentity(bundle: string, options?: { run?: (command: string, args: string[]) => string }): {
    stable: boolean;
    requirement: string;
    reason: string;
  };
  bundleRoot(execPath: string): string;
  loginItemIdentityNotice(identity: { stable: boolean }): string | undefined;
};

// A certificate gives the bundle a requirement that is the same in every build; an ad-hoc
// signature has only the cdhash of that exact build, so macOS treats every update as a new app.
test("a bundle signed with a certificate keeps one identity across builds", () => {
  const identity = bundleIdentity("/Applications/LumenBox.app", {
    run: () => 'Executable=/Applications/LumenBox.app/Contents/MacOS/LumenBox\n# designated => identifier "io.lumenbox.app" and certificate leaf = H"44d01f91e4bb631a9d4818e015cf2d1b26e7240b"\n',
  });
  assert.equal(identity.stable, true);
  assert.equal(identity.reason, "certificate");
  assert.equal(loginItemIdentityNotice(identity), undefined);
});

test("a bundle signed ad-hoc is told so, and told what to do about it", () => {
  const identity = bundleIdentity("/Applications/LumenBox.app", {
    run: () => "# designated => cdhash H\"7ea98c3e637e16f093313cfbceab3beb34b07444\"\n",
  });
  assert.equal(identity.stable, false);
  assert.equal(identity.reason, "cdhash");
  const notice = loginItemIdentityNotice(identity);
  assert.match(notice ?? "", /Login Items row for every build/);
  assert.match(notice ?? "", /LUMENBOX_MAC_SIGNING=self-signed/);
});

test("a bundle whose requirement cannot be read is not accused of anything", () => {
  const identity = bundleIdentity("/Applications/LumenBox.app", {
    run: () => {
      throw new Error("codesign: no such file");
    },
  });
  assert.equal(identity.stable, true);
  assert.equal(identity.reason, "unknown");
  assert.equal(loginItemIdentityNotice(identity), undefined);
});

test("the bundle a binary belongs to is found from its path", () => {
  assert.equal(bundleRoot("/Applications/LumenBox.app/Contents/MacOS/LumenBox"), "/Applications/LumenBox.app");
  assert.equal(bundleRoot("/Users/someone/agentbox/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"), "/Users/someone/agentbox/node_modules/electron/dist/Electron.app");
  assert.equal(bundleRoot("/usr/local/bin/node"), "");
});
