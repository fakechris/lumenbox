/**
 * The local signing identity for macOS builds: one certificate for every build, so macOS keeps
 * one Login Items row for the app instead of one per version.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  LOCAL_IDENTITY,
  ensureLocalCertificate,
  localCertificateCommands,
  localCertificateConfig,
  localKeychainPath,
} from "./mac-local-signing.mjs";

test("the certificate lives in a keychain of this user's own, beside the login one", () => {
  assert.equal(localKeychainPath({ HOME: "/Users/someone" }), "/Users/someone/Library/Keychains/lumenbox-local.keychain-db");
});

test("the certificate asks for code signing and nothing else", () => {
  const config = localCertificateConfig();
  assert.match(config, new RegExp(`CN = ${LOCAL_IDENTITY}`));
  assert.match(config, /extendedKeyUsage = codeSigning/);
  assert.match(config, /basicConstraints = critical, CA:TRUE/);
});

test("making the certificate is a fixed sequence, and the private key leaves with the work directory", () => {
  const commands = localCertificateCommands({ keychain: "/kc", workDir: "/work", password: "pw" });
  assert.deepEqual(commands.map(step => step.command), ["openssl", "openssl", "security", "security", "security"]);
  assert.ok(commands[1].args.includes("pass:pw"), "the p12 carries the key");
  assert.ok(commands[1].fallback !== undefined, "an openssl without the legacy algorithms is the second way to write the p12");
  assert.ok(commands[2].args.includes("-T"), "codesign is named as the program allowed to use the key");
  assert.ok(commands[3].args.includes("set-key-partition-list"), "the key may be used without asking for a password");
  assert.ok(commands[4].args.includes("add-trusted-cert"), "codesign counts an untrusted certificate as no identity");
});

test("an openssl that cannot write the legacy p12 writes it the other way instead", () => {
  const calls = [];
  const run = (command, args) => {
    calls.push([command, args]);
    if (args[0] === "find-identity") return { code: 0, output: "0 valid identities found\n" };
    if (command === "openssl" && args.includes("-legacy")) return { code: 1, output: "unknown option -legacy" };
    return { code: 0, output: "" };
  };
  ensureLocalCertificate({ run, env: { HOME: "/Users/someone" } });
  assert.ok(calls.some(([command, args]) => command === "openssl" && args[0] === "pkcs12" && !args.includes("-legacy")));
});

test("a certificate that is already there is kept, so every build carries the same identity", () => {
  const calls = [];
  const run = (command, args) => {
    calls.push([command, args]);
    if (args[0] === "find-identity") return { code: 0, output: `1) 44D01F91 "LumenBox Local Code Signing"\n` };
    return { code: 0, output: "" };
  };
  const { identity } = ensureLocalCertificate({ run, env: { HOME: "/Users/someone" } });
  assert.equal(identity, LOCAL_IDENTITY);
  assert.equal(calls.some(([command]) => command === "openssl"), false, "no second certificate is made");
});

test("without a certificate one is made, and the keychain that holds it is created first", () => {
  const calls = [];
  const run = (command, args) => {
    calls.push([command, args]);
    if (args[0] === "find-identity") return { code: 0, output: "0 valid identities found\n" };
    return { code: 0, output: "" };
  };
  const { keychain } = ensureLocalCertificate({ run, env: { HOME: "/Users/someone" } });
  assert.equal(keychain, "/Users/someone/Library/Keychains/lumenbox-local.keychain-db");
  assert.deepEqual(calls[0], ["security", ["create-keychain", "-p", "", keychain]]);
  assert.ok(calls.some(([command, args]) => command === "openssl" && args[0] === "req"));
});

test("a certificate that cannot be made is an error, not a build that quietly stays unsigned", () => {
  const run = (command, args) => {
    if (args[0] === "find-identity") return { code: 0, output: "0 valid identities found\n" };
    if (command === "openssl") return { code: 1, output: "openssl: cannot read the configuration file" };
    return { code: 0, output: "" };
  };
  assert.throws(() => ensureLocalCertificate({ run, env: { HOME: "/Users/someone" } }), /openssl failed to make the local certificate/);
});
