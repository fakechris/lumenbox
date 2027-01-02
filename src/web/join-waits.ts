/**
 * A phone, or a page in a browser, waiting for an Admin (docs/106 §8.1): somebody signed in through a channel, is not
 * let in yet, and sees what was decided without signing in again. A phone goes in by itself once they are let in.
 *
 * The answer that says so (`asked_to_join`) gives the phone a **wait token**. It proves one thing, the sign-in that was
 * just made, `<door>:<subject>`, and lets nobody in: `POST /auth/join/check` takes it and answers from the roster as it
 * is at that moment. Once an Admin let the person in, the check is the end of the sign-in: a device credential is made
 * and the token is spent. The phone decides nothing; it asks again while its page is open, as often as the answer says.
 *
 * A wait ends after seven days, when the door is given another app or organisation (the same subject there can be
 * somebody else), when the request is no longer waiting and the person was not let in, and when their access ends. Then
 * the phone is told that it is over, and its person signs in again. A request turned down ends the waits it had at that
 * moment (`turnedDown`), not at the phone's next check: a later request or approval must not bring an old one back.
 * It is told apart from the other ends (`declined`), so that the person reads an answer and not that time ran out.
 *
 * A **page**'s wait (`beginOnPage`, join-wait-page.ts) only shows: `look` spends nothing and signs nobody in, and its token
 * is no phone's. A browser can be anybody's by the time an Admin answers, so there the person signs in with one press.
 *
 * Kept: `<home>/join-waits.json`, 0600, replaced whole, with the SHA-256 of each token and never the token. On disk
 * because an approval can take days and a restart must not end every wait. A file that cannot be read or written only
 * costs the convenience: the phone signs in again, as before there were waits.
 */
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";

export const WAIT_PREFIX = "lbxw_";
export const WAIT_TTL_MS = 7 * 24 * 60 * 60_000;
/** How long a phone with its page open waits between two checks. */
export const CHECK_AGAIN_SECONDS = 15;
const MAX_WAITS = 10_000;
/** One person's phones: past this many, their oldest wait goes. */
const MAX_PER_PERSON = 5;

/** Where somebody who asked to join stands now: let in, still with the Admins, or neither. Judged by activation-routes.ts. */
export type JoinStanding = { state: "admitted"; principalId: string } | { state: "asked" } | { state: "ended" };

/** What a wait is judged by, now. */
export interface JoinDesk {
  /** Which app and organisation the door signs people in with now; undefined when it has none. */
  source(providerId: string): string | undefined;
  /** `looking`: nobody is signed in by the answer. */
  standing(providerId: string, subject: string, looking?: boolean): JoinStanding;
}

/** Whose wait it is: the identity their sign-in proved. */
export interface Waiting { providerId: string; identity: string }
/** A sign-in that asked to join, with the door's app and organisation at the moment it was made. */
export interface AskedSignIn extends Waiting { source: string | undefined }
interface StoredWait extends Waiting { hash: string; source: string; at: number; turnedDown?: true; /** A page in a browser, which is shown the answer and never let in by it. */ page?: true }

/** `unknown`: no wait of ours, or one over for too long to be remembered. */
export type WaitCheck = ({ state: "admitted"; principalId: string } & Waiting) | { state: "asked" } | { state: "ended" } | { state: "declined" } | { state: "unknown" };
/** What a page that waits shows. */
export type WaitSeen = { state: "admitted" | "asked" | "ended" | "declined" } & Waiting;

const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");
const isWait = (value: unknown): value is StoredWait => {
  const wait = value as Partial<StoredWait> | null;
  return typeof wait?.hash === "string" && typeof wait.providerId === "string" && typeof wait.identity === "string" && typeof wait.source === "string" && typeof wait.at === "number";
};

export class JoinWaits {
  /** By the token's hash, oldest first. */
  private waits = new Map<string, StoredWait>();

  constructor(private readonly path: string | undefined, private readonly desk: JoinDesk, private readonly log: (line: string) => void = () => {}, private readonly now: () => number = Date.now) {
    if (path === undefined || !existsSync(path)) return;
    try {
      const kept = (JSON.parse(readFileSync(path, "utf8")) as { waits?: unknown[] }).waits ?? [];
      this.waits = new Map(kept.filter(isWait).map(wait => [wait.hash, wait]));
    } catch (error) {
      log(`join waits: ${path} is unreadable (${error instanceof Error ? error.message : String(error)}); phones that wait for an Admin sign in again`);
    }
  }

  private save(): void {
    if (this.path === undefined) return;
    const partial = `${this.path}.partial`;
    writeFileSync(partial, `${JSON.stringify({ waits: [...this.waits.values()] })}\n`, { mode: 0o600 });
    chmodSync(partial, 0o600);
    renameSync(partial, this.path);
  }

  /**
   * Waits ended, which a restart must not bring back. Where that cannot be written the whole file goes: the other phones
   * wait on until a restart, or until the next save writes them again. Never in the way of what else ends with an access.
   */
  private saveEnded(): void {
    try { this.save(); } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      try {
        if (this.path !== undefined) rmSync(this.path, { force: true });
        this.log(`join waits: not written (${why}), so the file was removed; phones that wait for an Admin sign in again after a restart`);
      } catch { this.log(`join waits: an ended wait is still on disk (${why})`); }
    }
  }

  private over(wait: StoredWait): boolean { return this.now() - wait.at >= WAIT_TTL_MS; }

  /** A wait begins: the token is in the answer and nowhere else. Undefined when it cannot be kept; the person then signs in again once they are let in. */
  begin(asked: AskedSignIn): string | undefined { return this.start(asked, false); }

  /** As `begin`, for a page in a browser. One that waits for the same person already keeps its wait. */
  beginOnPage(asked: AskedSignIn, has?: string): string | undefined {
    const before = has === undefined ? undefined : this.look(has);
    return before?.state === "asked" && before.identity === asked.identity ? has : this.start(asked, true);
  }

  private start({ providerId, identity, source }: AskedSignIn, page: boolean): string | undefined {
    // The door was given another app since the sign-in: the identity it proved means nothing there.
    if (source === undefined || source !== this.desk.source(providerId)) return undefined;
    for (const [hash, wait] of this.waits) if (this.over(wait)) this.waits.delete(hash);
    const theirs = [...this.waits.values()].filter(wait => wait.identity === identity && (wait.page === true) === page);
    for (const wait of theirs.slice(0, Math.max(0, theirs.length - MAX_PER_PERSON + 1))) this.waits.delete(wait.hash);
    for (const hash of this.waits.keys()) { if (this.waits.size < MAX_WAITS) break; this.waits.delete(hash); }
    const token = `${WAIT_PREFIX}${randomBytes(32).toString("hex")}`, hash = hashOf(token);
    this.waits.set(hash, { hash, providerId, identity, source, at: this.now(), ...(page ? { page: true as const } : {}) });
    try { this.save(); } catch (error) {
      this.waits.delete(hash);
      this.log(`join waits: not kept (${error instanceof Error ? error.message : String(error)}); this phone signs in again once its person is let in`);
      return undefined;
    }
    return token;
  }

  private standing(wait: StoredWait, looking = false): JoinStanding | { state: "declined" } {
    if (this.over(wait) || this.desk.source(wait.providerId) !== wait.source) return { state: "ended" };
    return wait.turnedDown === true ? { state: "declined" } : this.desk.standing(wait.providerId, wait.identity.slice(wait.providerId.length + 1), looking);
  }

  /** Where a page's wait stands. Undefined for a token this server does not know, and for a phone's. */
  look(token: string): WaitSeen | undefined {
    const wait = this.waits.get(hashOf(token));
    return wait?.page === true ? { state: this.standing(wait, true).state, providerId: wait.providerId, identity: wait.identity } : undefined;
  }

  /** What became of a phone's wait. One that is over is forgotten; one whose person was let in is spent by this answer. */
  check(token: string): WaitCheck {
    const hash = hashOf(token), wait = this.waits.get(hash);
    if (wait === undefined || wait.page === true) return { state: "unknown" };
    const { providerId, identity } = wait, standing = this.standing(wait);
    if (standing.state === "asked") return standing;
    this.waits.delete(hash);
    // Before anything is made from it: a wait that cannot be written down as spent makes no device, and stands.
    try { this.save(); } catch (error) { this.waits.set(hash, wait); throw error; }
    return standing.state === "admitted" ? { ...standing, providerId, identity } : standing;
  }

  /** An Admin turned this request down: its waits are over now, and each phone is told so when it asks. */
  turnedDown(identity: string): void {
    const ended = [...this.waits.values()].filter(wait => wait.identity === identity);
    if (ended.length === 0) return;
    for (const wait of ended) this.waits.set(wait.hash, { ...wait, turnedDown: true });
    this.saveEnded();
  }

  /** These sign-ins' access ended: a wait of theirs must not make a device afterwards. */
  dropFor(identities: readonly string[]): void {
    const gone = [...this.waits.values()].filter(wait => identities.includes(wait.identity));
    if (gone.length === 0) return;
    for (const wait of gone) this.waits.delete(wait.hash);
    this.saveEnded();
  }
}
