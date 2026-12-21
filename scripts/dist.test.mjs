/** The dist wrapper's notarization parts (INV-1450): which credentials notarytool gets, and how its answer is read. */

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { test } from "node:test";
import { buildAdhoc, buildSelfSigned, notaryCredentials, submissionStatus } from "./dist.mjs";

test("ad-hoc packaging uses only an empty keychain, with notarization disabled, and cleans up on failure", () => {
  const calls = [];
  const failed = new Error("build failed");
  assert.throws(() => buildAdhoc(["--mac"], { CSC_LINK: "unused", CSC_KEY_PASSWORD: "unused", CSC_NAME: "unused", CSC_KEYCHAIN: "other" },
    (...args) => {
      calls.push(args);
      if (args[0] === "electron-builder") throw failed;
    }), error => error === failed);
  const keychain = calls[0][1].at(-1);
  assert.deepEqual(calls[0].slice(0, 2), ["security", ["create-keychain", "-p", "", keychain]]);
  assert.deepEqual(calls[1][1], ["--mac", "-c.mac.identity=-", "-c.mac.notarize=false", "-c.mac.hardenedRuntime=false"]);
  assert.deepEqual(calls[1][2].env, { CSC_IDENTITY_AUTO_DISCOVERY: "false", CSC_KEYCHAIN: keychain });
  assert.deepEqual(calls[2].slice(0, 2), ["security", ["delete-keychain", keychain]]);
  assert.equal(existsSync(dirname(keychain)), false);
});

test("a local build is signed by the sign hook, with the certificate's own keychain", () => {
  const calls = [];
  buildSelfSigned(["--mac"], { CSC_NAME: "unused" }, (...args) => {
    calls.push(args);
  }, () => ({ keychain: "/Users/someone/Library/Keychains/lumenbox-local.keychain-db" }));
  // codesign finds an identity by name among the keychains the user searches, so the local one
  // joins that list for the build and the list is put back as it was afterwards.
  assert.deepEqual(calls[0][1], ["list-keychains", "-d", "user"]);
  assert.deepEqual(calls[1][1], ["list-keychains", "-d", "user", "-s", "/Users/someone/Library/Keychains/lumenbox-local.keychain-db"]);
  assert.deepEqual(calls[2][1], [
    "--mac",
    "-c.mac.identity=-",
    "-c.mac.sign=electron/mac-local-sign.mjs",
    "-c.mac.notarize=false",
    "-c.mac.hardenedRuntime=false",
  ]);
  assert.deepEqual(calls[2][2].env, {
    CSC_IDENTITY_AUTO_DISCOVERY: "false",
    CSC_KEYCHAIN: "/Users/someone/Library/Keychains/lumenbox-local.keychain-db",
  });
  assert.deepEqual(calls[3][1], ["list-keychains", "-d", "user", "-s"]);
});

test("credentials come from the variables electron-builder reads, the keychain profile first, and none means none", () => {
  assert.deepEqual(notaryCredentials({ APPLE_KEYCHAIN_PROFILE: "lumenbox", APPLE_API_KEY: "/k.p8", APPLE_API_KEY_ID: "K", APPLE_API_ISSUER: "I" }), ["--keychain-profile", "lumenbox"]);
  assert.deepEqual(notaryCredentials({ APPLE_API_KEY: "/k.p8", APPLE_API_KEY_ID: "K", APPLE_API_ISSUER: "I" }), ["--key", "/k.p8", "--key-id", "K", "--issuer", "I"]);
  assert.deepEqual(notaryCredentials({ APPLE_ID: "a@b", APPLE_APP_SPECIFIC_PASSWORD: "p", APPLE_TEAM_ID: "T" }), ["--apple-id", "a@b", "--password", "p", "--team-id", "T"]);
  assert.equal(notaryCredentials({ APPLE_API_KEY: "/k.p8", APPLE_API_KEY_ID: "K" }), undefined, "an incomplete set is no credentials, not a half-attempt");
  assert.equal(notaryCredentials({}), undefined);
});

test("only an Accepted submission counts", () => {
  const done = "Conducting pre-submission checks for LumenBox-0.3.9-arm64.dmg and initiating connection to the Apple notary service...\nProcessing complete\n  id: 2efe2717-52ef-43a5-96dc-0797e4ca1041\n  status: Accepted\n";
  assert.equal(submissionStatus(done), "Accepted");
  assert.equal(submissionStatus(done.replace("Accepted", "Invalid")), "Invalid");
  assert.equal(submissionStatus("Error: HTTP status code: 401. Unable to authenticate."), undefined);
});
