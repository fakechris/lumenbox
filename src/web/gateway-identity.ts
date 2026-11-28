/**
 * Who the control plane's gateway says a request is, signed so the box can check it itself
 * (docs/10 S-4, docs/106 §5 R9; INV-2217).
 *
 * Before this, a box behind the gateway believed `x-agentbox-user` and `x-agentbox-role` because
 * they arrived with its UI token. That token sits in the box's own environment, so anything that
 * read it there — an agent with sudo, a leaked environment — could name any person of that
 * organisation, Admin included. Now the gateway signs who it signed in with an Ed25519 key only
 * the gateway holds; the box is handed the public half (`AGENTBOX_GATEWAY_IDENTITY_KEY`) and,
 * once it has it, believes nothing about a person that is not signed with it.
 *
 * What it does not change: the UI token is still the operator's machine credential, so holding it
 * still makes a caller the operator, never a person; and the gateway holds every box's token and
 * the signing key, so a gateway that is compromised has every box. An assertion is good for as long
 * as the gateway's session it was made from (twelve hours), because a desktop socket asks again who
 * it carries for as long as it is open; it is not bound to one request, so one seen on the wire
 * inside the cluster can be replayed to that box until it expires.
 *
 * The wire form is `v1.<payload>.<signature>`, base64url, payload `{"u":…,"r":…,"exp":…}` with
 * `exp` in milliseconds. It reads no environment: callers pass the key they were given.
 */
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

export const IDENTITY_HEADER = "x-agentbox-identity";

/** The variable a box is told the gateway's public key in: base64 of its SPKI DER. */
export const GATEWAY_IDENTITY_KEY_ENV = "AGENTBOX_GATEWAY_IDENTITY_KEY";

export interface Asserted {
  userId: string;
  /** In the gateway's vocabulary (owner, member, viewer); auth.ts translates it. */
  role: string;
}

export function signIdentity(key: KeyObject, who: Asserted, expiresAt: number): string {
  const payload = Buffer.from(JSON.stringify({ u: who.userId, r: who.role, exp: expiresAt })).toString("base64url");
  const signature = sign(null, Buffer.from(`v1.${payload}`), key).toString("base64url");
  return `v1.${payload}.${signature}`;
}

/** The person and role a valid, unexpired assertion names; undefined for anything else, with no reason given to the caller. */
export function verifyIdentity(key: KeyObject, value: string | undefined, now = Date.now()): Asserted | undefined {
  if (value === undefined) return undefined;
  const parts = value.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") return undefined;
  const [, payload, signature] = parts as [string, string, string];
  let good = false;
  try {
    good = verify(null, Buffer.from(`v1.${payload}`), key, Buffer.from(signature, "base64url"));
  } catch {
    return undefined;
  }
  if (!good) return undefined;
  let body: unknown;
  try {
    body = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return undefined;
  }
  const { u, r, exp } = (body ?? {}) as { u?: unknown; r?: unknown; exp?: unknown };
  if (typeof u !== "string" || u === "" || typeof r !== "string" || typeof exp !== "number" || exp <= now) return undefined;
  return { userId: u, role: r };
}

/** The public half as a box is told it. */
export function publicKeyText(key: KeyObject): string {
  return createPublicKey(key).export({ type: "spki", format: "der" }).toString("base64");
}

/** A box's key from what it was told; a value that is not an Ed25519 public key stops the start, because a box that cannot check would believe nobody. */
export function parsePublicKey(text: string): KeyObject {
  let key: KeyObject;
  try {
    key = createPublicKey({ key: Buffer.from(text.trim(), "base64"), format: "der", type: "spki" });
  } catch {
    throw new Error(`${GATEWAY_IDENTITY_KEY_ENV} is not a public key (base64 of an Ed25519 SPKI). Refusing to start a box that could not check who the gateway says a person is.`);
  }
  if (key.asymmetricKeyType !== "ed25519") throw new Error(`${GATEWAY_IDENTITY_KEY_ENV} is a ${key.asymmetricKeyType} key; the gateway signs with Ed25519.`);
  return key;
}

/**
 * The gateway's signing key, kept beside its session secret so a restart keeps every box able to
 * check it. Minted on the first start, mode 0600. Changing it means the boxes are re-created
 * (they are told the public half when they are made).
 */
export function loadGatewayIdentityKey(path: string): KeyObject {
  if (existsSync(path)) return createPrivateKey(readFileSync(path, "utf8"));
  const { privateKey } = generateKeyPairSync("ed25519");
  writeFileSync(path, privateKey.export({ type: "pkcs8", format: "pem" }), { encoding: "utf8", mode: 0o600 });
  return privateKey;
}

let parsed: { text: string; key: KeyObject } | undefined;

/**
 * What a box believes about a person (auth.ts `callerOf`): `false` with no gateway in front, the
 * gateway's public key when the box was told one — only signed assertions count — and `true` for a
 * gateway that sends plain headers (a box made before the gateway signed). Parsed once per key.
 */
export function gatewayTrust(behindGateway: boolean, keyText: string | undefined): boolean | KeyObject {
  if (!behindGateway) return false;
  if (keyText === undefined) return true;
  if (parsed?.text !== keyText) parsed = { text: keyText, key: parsePublicKey(keyText) };
  return parsed.key;
}
