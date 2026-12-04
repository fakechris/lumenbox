/**
 * A desktop a routine's run borrows, and gives back (docs/120, INV-2684).
 *
 * A routine that drives a desktop runs beside its agent's main conversation, so it cannot have the agent's own screen:
 * it borrows a free one for the run. The person logs in once, on the agent's own desktop, and the borrowed desktop's
 * browser starts already logged in — because before it starts, its profile is a copy of what carries a login in the
 * agent's: the cookie database and local storage. Nothing else: not history, downloads, saved passwords or settings.
 * One way only: the borrowed browser never writes into the agent's profile, and the copy is deleted when the run is over.
 *
 * Measured in a box (docs/120 §2): Chromium here has no keyring, so cookies are sealed with the fixed key of its basic
 * store (`v10`), the same for every profile in the box — a copy opens as the original does, and `Local State` is not
 * needed. The agent's browser is normally running and writing while this copies, so the cookie database is copied with
 * SQLite's backup in a single step, under one read lock: never half a commit. (In steps, it restarts on every write and
 * may never finish.) Local storage is LevelDB, whose files are appended to and never rewritten in place.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, copyFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { isDisplayIndex } from "../protocol/index.ts";
import type { BorrowDisplayRequest, BorrowDisplayResult, ReturnDisplayRequest, ReturnDisplayResult } from "../protocol/borrowed-desktop.ts";
import { DisplayGuardError, type DisplayManager } from "./displays.ts";

/** Where box-chrome keeps a desktop's browser profile (`docker/box/box-chrome`): one per desktop. */
export const profileOf = (index: number, home = homedir()): string => join(home, ".config", `box-chrome-${index}`);

/** The cookie database, wherever this Chromium keeps it (`Default/Cookies` in the box's; `Default/Network/Cookies` in newer ones). */
const COOKIE_DBS = ["Default/Cookies", "Default/Network/Cookies"];
const LOCAL_STORAGE = "Default/Local Storage/leveldb";

/** Copies what carries a login from one profile into a fresh one; what was copied, as paths in the profile. */
export async function copyLogin(from: string, to: string): Promise<string[]> {
  rmSync(to, { recursive: true, force: true });
  mkdirSync(join(to, "Default"), { recursive: true });
  const copied: string[] = [];
  for (const path of COOKIE_DBS) {
    if (!existsSync(join(from, path))) continue;
    mkdirSync(dirname(join(to, path)), { recursive: true });
    const source = new DatabaseSync(join(from, path), { readOnly: true, timeout: 5_000 });
    try { await backup(source, join(to, path), { rate: -1 }); } finally { source.close(); }
    copied.push(path);
  }
  if (existsSync(join(from, LOCAL_STORAGE))) {
    mkdirSync(join(to, LOCAL_STORAGE), { recursive: true });
    // LOCK is the running browser's; the new one takes its own.
    for (const name of readdirSync(join(from, LOCAL_STORAGE)).filter(name => name !== "LOCK")) {
      copyFileSync(join(from, LOCAL_STORAGE, name), join(to, LOCAL_STORAGE, name));
      copied.push(`${LOCAL_STORAGE}/${name}`);
    }
  }
  return copied;
}

/** The browser processes started on a profile: the argument box-chrome passes, matched exactly. */
function browserPids(profile: string): number[] {
  const flag = `--user-data-dir=${profile}`;
  let entries: string[];
  try { entries = readdirSync("/proc").filter(name => /^\d+$/.test(name)); } catch { return []; }
  return entries.map(Number).filter(pid => {
    try { return readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").includes(flag); } catch { return false; }
  });
}

/** Closes the browser on a profile, if one is running, and waits for it to go. */
export async function closeBrowser(profile: string, waitMs = 5_000): Promise<void> {
  const signal = (name: NodeJS.Signals) => { for (const pid of browserPids(profile)) { try { process.kill(pid, name); } catch { /* gone */ } } };
  signal("SIGTERM");
  for (const until = Date.now() + waitMs; Date.now() < until && browserPids(profile).length > 0;) await new Promise(resolve => setTimeout(resolve, 200));
  signal("SIGKILL");
}

type Displays = Pick<DisplayManager, "assertOwner" | "ensure" | "has" | "stopNow">;

function checked(body: { index?: unknown; owner?: unknown }): { index: number; owner: string } {
  if (!isDisplayIndex(body.index as number) || typeof body.owner !== "string" || body.owner === "") throw new DisplayGuardError("A borrowed desktop needs its index and its owner.");
  return { index: body.index as number, owner: body.owner };
}

/**
 * Lends a desktop: a fresh profile with the login copied in, then the desktop brought up bound to the agent's claim.
 * Refused when the desktop is running already — it is somebody's — or the agent's own, or another agent's.
 */
export async function borrowDesktop(displays: Displays, body: BorrowDisplayRequest, home?: string): Promise<BorrowDisplayResult> {
  const { index, owner } = checked(body);
  if (!isDisplayIndex(body.from) || body.from === index) throw new DisplayGuardError("A borrowed desktop copies from the agent's own desktop, which is another one.");
  displays.assertOwner(index, owner);
  displays.assertOwner(body.from, owner);
  if (displays.has(index)) throw new DisplayGuardError(`Desktop ${index} is running already, so it is not free to borrow.`);
  const profile = profileOf(index, home);
  await closeBrowser(profile); // one left behind by a run that never gave its desktop back
  const copied = await copyLogin(profileOf(body.from, home), profile);
  await displays.ensure(index, owner);
  return { index, copied };
}

/** Takes a borrowed desktop back: its browser closed, its copied profile deleted, the desktop stopped. */
export async function returnDesktop(displays: Displays, browser: { forget: (index: number) => void }, body: ReturnDisplayRequest, home?: string): Promise<ReturnDisplayResult> {
  const { index, owner } = checked(body);
  displays.assertOwner(index, owner);
  browser.forget(index);
  const profile = profileOf(index, home);
  await closeBrowser(profile);
  rmSync(profile, { recursive: true, force: true });
  return displays.stopNow(index);
}
