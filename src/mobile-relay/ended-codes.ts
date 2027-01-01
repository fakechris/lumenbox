/**
 * Why a QR code no longer works, for a while after it stopped: a phone that scans a code already used, or one
 * whose two minutes are over, is told which, instead of one refusal for every code that is not live. Kept as
 * hashes, in memory, for an hour from when it stopped, and never more than `MAX_ENDED` of them; past that the code is unknown, like
 * one this installation never showed. Both kinds of code remember here: an organisation's sign-in code
 * (web/device-sign-in.ts) and a personal installation's pairing secret (pairing.ts).
 */
import { createHash } from "node:crypto";

export const ENDED_CODE_TTL_MS = 60 * 60_000;
const MAX_ENDED = 10_000;

/** `used`: a phone used it. `expired`: its time is over, or the sign-in it was shown from is. */
export type EndedWhy = "used" | "expired";

/** What a scanned code is, read without spending it: who it was shown by and until when, or why it does not work. */
export type CodeLook<T> = { status: "ready"; holder: T; expiresAt: number } | { status: EndedWhy | "unknown" };

/** The one form a code is kept in, here and where it is live: never the code. */
export const codeHash = (code: string | Uint8Array): string => createHash("sha256").update(code).digest("hex");

export class EndedCodes {
  private readonly codes = new Map<string, { why: EndedWhy; at: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  /** `at`: when it stopped, which for an expired code is its expiry, not the later moment somebody looked. */
  note(hash: string, why: EndedWhy, at: number = this.now()): void {
    const now = this.now();
    if (now - at > ENDED_CODE_TTL_MS) return;
    for (const [key, ended] of this.codes) { if (now - ended.at <= ENDED_CODE_TTL_MS && this.codes.size < MAX_ENDED) break; this.codes.delete(key); }
    this.codes.set(hash, { why, at });
  }

  why(hash: string): EndedWhy | undefined {
    const found = this.codes.get(hash);
    return found === undefined || this.now() - found.at > ENDED_CODE_TTL_MS ? undefined : found.why;
  }
}
