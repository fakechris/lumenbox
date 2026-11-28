/**
 * Passwords on the control plane's list, kept as a slow hash rather than in clear (docs/10 S-3,
 * docs/106 §5 R9; INV-2217).
 *
 * `scrypt.<log2 N>.<salt>.<hash>`, base64url, r = 8, p = 1, 32 bytes: what `agentbox control
 * hash-password` prints and what goes where the password was in `AGENTBOX_CONTROL_USERS`
 * (`alice:scrypt.15.…:acme`). A list may still hold a password in clear below the public level, and
 * says how many at start; at public it does not start (web/exposure.ts). Wrong tries wait and are
 * recorded by the gateway's sign-in limits (R4), which is the lockout S-3 asked for. Not here: a
 * second factor, and a person changing their own password — the operator edits the list.
 */
import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";

const PREFIX = "scrypt";
const LOG_N = 15;
const KEY_BYTES = 32;
/** 128 · N · r is 32 MiB at the default cost; scrypt refuses at its own 32 MiB default. */
const MAX_MEMORY = 128 * 1024 * 1024;

function derive(password: string, salt: Buffer, logN: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, KEY_BYTES, { N: 2 ** logN, r: 8, p: 1, maxmem: MAX_MEMORY }, (error, key) => (error ? reject(error) : resolve(key)));
  });
}

export async function hashPassword(password: string, logN = LOG_N): Promise<string> {
  if (password === "") throw new Error("An empty password cannot be hashed into a list anyone signs in with.");
  const salt = randomBytes(16);
  const key = await derive(password, salt, logN);
  return `${PREFIX}.${logN}.${salt.toString("base64url")}.${key.toString("base64url")}`;
}

interface Parsed {
  logN: number;
  salt: Buffer;
  key: Buffer;
}

function parse(stored: string): Parsed | undefined {
  const parts = stored.split(".");
  if (parts.length !== 4 || parts[0] !== PREFIX) return undefined;
  const logN = Number(parts[1]);
  if (!Number.isInteger(logN) || logN < 10 || logN > 20) return undefined;
  const salt = Buffer.from(parts[2]!, "base64url");
  const key = Buffer.from(parts[3]!, "base64url");
  if (salt.length < 16 || key.length !== KEY_BYTES) return undefined;
  return { logN, salt, key };
}

/** Whether a list entry's password field is a hash this module made. */
export function isPasswordHash(stored: string): boolean {
  return parse(stored) !== undefined;
}

/** A dummy to derive against when the user does not exist, so the answer takes as long either way. */
const ABSENT: Parsed = { logN: LOG_N, salt: randomBytes(16), key: randomBytes(KEY_BYTES) };

/** Whether `password` matches `stored` — a hash, or `undefined` for a user who is not on the list (always false, same cost). */
export async function verifyPasswordHash(password: string, stored: string | undefined): Promise<boolean> {
  const parsed = (stored !== undefined ? parse(stored) : undefined) ?? ABSENT;
  const key = await derive(password, parsed.salt, parsed.logN);
  return timingSafeEqual(key, parsed.key) && parsed !== ABSENT && stored !== undefined;
}

/** `printf '%s' "$PASSWORD" | agentbox control hash-password`: one password on the input, its hash out; the password is never echoed. */
export async function hashPasswordFrom(input: AsyncIterable<Buffer | string>): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of input) chunks.push(Buffer.from(chunk));
  return hashPassword(Buffer.concat(chunks).toString("utf8").replace(/\r?\n$/, ""));
}
