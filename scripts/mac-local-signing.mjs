/**
 * A signing identity for local macOS builds that is the same from one build to the next.
 *
 * macOS records a login item against the app's *code identity*. An ad-hoc signature has no
 * identity beyond the cdhash of that exact build, so every update looks like a different app to
 * the system and the Login Items list grows by one row per version: ten on one machine, every
 * row with the same name and the same path, each removed on its own. A certificate gives the
 * bundle a designated requirement that does not change between builds (`identifier
 * "io.lumenbox.app" and certificate leaf = H"..."`), so the system updates one record and the
 * list keeps exactly one row. Measured on macOS 14.6 with a purpose-built test app: two builds
 * under an ad-hoc signature left two rows, two builds under this certificate left one.
 *
 * The certificate is self-signed and trusted only in a keychain of this user's own. It says
 * "built on this machine", not "built by us", and it is not a release identity — a release is
 * signed with the Developer ID (docs/27). Electron-builder's own identity lookup accepts only
 * Apple's certificate names, so this certificate is applied by the sign hook
 * (electron/mac-local-sign.mjs) with the same library electron-builder itself uses.
 */

import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

/** The name of the local certificate, and the identity electron-builder and codesign match on. */
export const LOCAL_IDENTITY = "LumenBox Local Code Signing";

/**
 * The keychain the local certificate lives in: one of this user's own, so a release build
 * (Developer ID) and a local build (this certificate) never search each other's certificates.
 */
export function localKeychainPath(env = process.env) {
  const home = env.HOME ?? homedir();
  return join(home, "Library", "Keychains", "lumenbox-local.keychain-db");
}

/** Runs a tool and returns { code, output } with stdout and stderr together. */
export function runTool(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8", timeout: 600_000, maxBuffer: 16 * 1024 * 1024 });
  if (result.error) return { code: 1, output: `${command} could not run: ${result.error.message}` };
  return { code: result.status ?? 1, output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
}

/**
 * The commands that make the certificate, in order. `password` opens the p12 that carries the
 * private key; it is random per certificate and thrown away with the p12, so nothing is stored.
 *
 * The p12 is written with the legacy algorithms where openssl has them: the keychain import on
 * macOS cannot read an AES-encrypted p12 and says the password is wrong, which it is not.
 */
export function localCertificateCommands({ keychain, workDir, password }) {
  const key = join(workDir, "key.pem");
  const certificate = join(workDir, "cert.pem");
  const p12 = join(workDir, "cert.p12");
  const config = join(workDir, "openssl.cnf");
  const exportP12 = ["pkcs12", "-export", "-out", p12, "-inkey", key, "-in", certificate, "-passout", `pass:${password}`];
  return [
    { command: "openssl", args: ["req", "-x509", "-newkey", "rsa:2048", "-keyout", key, "-out", certificate, "-days", "3650", "-nodes", "-config", config] },
    { command: "openssl", args: [...exportP12, "-legacy"], fallback: { command: "openssl", args: exportP12 } },
    // -T names the one program allowed to use the key without a prompt; codesign is that program.
    { command: "security", args: ["import", p12, "-k", keychain, "-P", password, "-T", "/usr/bin/codesign"] },
    // And the key itself, so codesign may use it without asking for a password.
    { command: "security", args: ["set-key-partition-list", "-S", "apple-tool:,apple:,codesign:", "-s", "-k", "", keychain] },
    // Trusted as a root so codesign counts it as a valid identity; the trust is this user's only.
    { command: "security", args: ["add-trusted-cert", "-r", "trustRoot", "-k", keychain, certificate] },
  ];
}

/** The openssl configuration that asks for a code-signing certificate and nothing else. */
export function localCertificateConfig(identity = LOCAL_IDENTITY) {
  return [
    "[req]",
    "distinguished_name = dn",
    "x509_extensions = ext",
    "prompt = no",
    "[dn]",
    `CN = ${identity}`,
    "[ext]",
    "basicConstraints = critical, CA:TRUE",
    "keyUsage = critical, digitalSignature, keyCertSign",
    "extendedKeyUsage = codeSigning",
    "",
  ].join("\n");
}

/**
 * The local certificate, made once and kept: the same certificate signs every later build, which
 * is the whole point of it. Returns the keychain it lives in and the identity name.
 */
export function ensureLocalCertificate({ run = runTool, env = process.env } = {}) {
  const keychain = localKeychainPath(env);
  if (!existsSync(keychain)) run("security", ["create-keychain", "-p", "", keychain]);
  run("security", ["unlock-keychain", "-p", "", keychain]);
  const found = run("security", ["find-identity", "-v", "-p", "codesigning", keychain]);
  if (!found.output.includes(`"${LOCAL_IDENTITY}"`)) {
    const workDir = mkdtempSync(join(tmpdir(), "lumenbox-local-cert-"));
    const password = randomBytes(24).toString("base64");
    try {
      writeFileSync(join(workDir, "openssl.cnf"), localCertificateConfig());
      for (const step of localCertificateCommands({ keychain, workDir, password })) {
        let result = run(step.command, step.args);
        // A step that has a second way to run it gets it when the first way is not available.
        if (result.code !== 0 && step.fallback !== undefined) result = run(step.fallback.command, step.fallback.args);
        if (result.code !== 0) throw new Error(`${step.command} failed to make the local certificate: ${result.output.trim()}`);
      }
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  }
  return { keychain, identity: LOCAL_IDENTITY };
}

/**
 * Signs an app bundle with the local certificate, the way electron-builder signs one with a
 * Developer ID: the same library, the same nested binaries, one identity.
 */
export async function signWithLocalCertificate(options, { env = process.env } = {}) {
  const { keychain, identity } = ensureLocalCertificate({ env });
  const { signAsync } = await import("@electron/osx-sign");
  await signAsync({ ...options, identity, keychain, identityValidation: false });
}
