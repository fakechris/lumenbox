/**
 * Who owns a desktop, by the record that outlives a boxd restart (moved out of displays.ts so a
 * borrowed desktop can be given back with its claim, INV-2684).
 */

import { createHash } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { envNumber } from "./desktop-resources.ts";

/**
 * Where a desktop's owner is remembered, so a boxd restart does not orphan it.
 *
 * The X servers, the window manager and everything an agent opened are separate processes: they
 * survive boxd being restarted in place, and are reattached to rather than recreated. Ownership,
 * though, lived only in this process's map — so after a restart the first agent to name a desktop
 * adopted a colleague's live screen, with their browser and their session on it, and locked the
 * original out of it.
 *
 * `/tmp` on purpose: exactly as long-lived as the desktops themselves. A container recreate clears
 * both, which is correct — there is nothing to own by then.
 *
 * A **hash** of the owner's token, never the token. The agent has a shell as this same uid and can
 * read this file; storing the token would hand it a colleague's desktop credential, which is worse
 * than the problem being fixed. A hash compares just as well.
 */
function ownerFile(index: number): string {
  return `/tmp/agentbox-display-${index}.owner`;
}

export function ownerHash(token: string): string {
  return createHash("sha256").update(token).digest("hex").slice(0, 32);
}

/**
 * How long a desktop stays claimed without its owner touching it.
 *
 * A claim with no expiry is a lock, and a lock held by an agent that no longer exists is a desktop
 * nobody can ever use again — one failure turned into a permanent one, fixable only by recreating
 * the container. That was the behaviour, and persisting the claim made it outlive the daemon too.
 *
 * An owner touches its desktop on every screenshot and every click, so an agent that is working
 * renews constantly and an agent that has stopped lets go on its own. Thirty minutes is the same
 * figure work claims use, and for the same reason: longer than any single stretch of real work,
 * shorter than a working day.
 */
// Floored at a minute: a zero or negative TTL configured by mistake would expire every lease
// instantly, turning the lease into no protection at all.
export const OWNER_TTL_MS = Math.max(60_000, envNumber("BOXD_DISPLAY_OWNER_TTL_MS", 30 * 60_000));

export function rememberOwner(index: number, token: string, log: (line: string) => void): void {
  const path = ownerFile(index);
  const temp = `${path}.${process.pid}.tmp`;
  try {
    // Temp-plus-rename, so a reader never sees a half-written claim. In-place writing let a torn or
    // interrupted write leave an empty or partial file, which the reader below then took for "no
    // owner" — and handed a live desktop, with its browser session, to the next agent. A rename is
    // atomic on one filesystem, so the file is only ever absent, the old claim, or the new one.
    writeFileSync(temp, JSON.stringify({ hash: ownerHash(token), at: Date.now() }), {
      encoding: "utf8",
      mode: 0o600,
    });
    renameSync(temp, path);
  } catch (error) {
    try {
      rmSync(temp, { force: true });
    } catch {
      // best effort
    }
    // Not fatal: the desktop works, it just loses its claim if this daemon restarts.
    log(`desktop ${index}: could not record its owner (${error instanceof Error ? error.message : String(error)})`);
  }
}

/** What a lease file says, kept three-way so "unreadable" is not confused with "free". */
type OwnerState =
  | { status: "owned"; hash: string }
  | { status: "free" }
  | { status: "unknown" };

export function recordedOwner(index: number, now = Date.now()): OwnerState {
  let text: string;
  try {
    text = readFileSync(ownerFile(index), "utf8").trim();
  } catch (error) {
    // Absent is free — no claim was ever made. Any other read error (EACCES, EIO) is *unknown*: we
    // cannot say the desktop is free, so we must not hand it to someone else. These differ because
    // "nobody owns it" and "we cannot tell who owns it" are opposite answers, and collapsing them
    // is what let a corrupt file read as an unclaimed desktop.
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return { status: "free" };
    return { status: "unknown" };
  }
  if (text === "") return { status: "unknown" }; // a torn write, not an absence
  let record: { hash?: string; at?: number };
  try {
    record = JSON.parse(text) as { hash?: string; at?: number };
  } catch {
    return { status: "unknown" };
  }
  if (typeof record.hash !== "string" || typeof record.at !== "number" || !Number.isFinite(record.at)) {
    return { status: "unknown" };
  }
  // A timestamp from the future is a clock that moved, not a valid age: treat it as fresh rather
  // than as expired, so a backward correction does not evict a live owner. A forward correction
  // past the TTL still expires it, which is the safe direction — the owner simply reclaims on its
  // next call.
  const age = record.at > now ? 0 : now - record.at;
  if (age > OWNER_TTL_MS) return { status: "free" };
  return { status: "owned", hash: record.hash };
}

/**
 * How a presented token relates to the recorded owner.
 *
 * `undefined` means "no live claim stands in the way" — free, or held by this same token. A string
 * is the refusal reason. Crucially, an *unknown* lease is a refusal, not a free pass: a file we
 * cannot read may be a live owner whose write was torn.
 */
export function ownerConflict(index: number, token: string | undefined): string | undefined {
  const state = recordedOwner(index);
  if (state.status === "free") return undefined;
  if (state.status === "unknown") {
    return `Desktop ${index}'s ownership record could not be read, so it is not being handed over.`;
  }
  if (token !== undefined && ownerHash(token) === state.hash) return undefined;
  return `Desktop ${index} belongs to another agent — it was claimed before this daemon restarted.`;
}

/** The claim is dropped with the desktop it was on: a borrowed desktop given back is nobody's. */
export function forgetOwner(index: number): void {
  rmSync(ownerFile(index), { force: true });
}
