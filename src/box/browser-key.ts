import { createPrivateKey, createPublicKey, generateKeyPairSync } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agentboxHome, embeddedHostEnabled } from "../config.ts";

export function browserKey(home = agentboxHome()) {
  if (embeddedHostEnabled()) throw new Error("Browser approvals require a separate host.");
  const file = join(home, "browser-consent.pem");
  try { return createPrivateKey(readFileSync(file)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const { privateKey } = generateKeyPairSync("ed25519");
  try {
    writeFileSync(file, privateKey.export({ format: "pem", type: "pkcs8" }), { mode: 0o600, flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    return createPrivateKey(readFileSync(file));
  }
  return privateKey;
}

export function browserPublicKey(home?: string) {
  if (embeddedHostEnabled()) return "";
  return createPublicKey(browserKey(home)).export({ format: "der", type: "spki" }).toString("base64");
}
