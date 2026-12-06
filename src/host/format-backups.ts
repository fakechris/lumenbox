/**
 * The copies taken before a home format migration, and how many of them are kept (docs/05 §2.0, INV-2772).
 *
 * A rewriting migration names the paths it changes (`backs` in home-format.ts); the copy before it holds
 * those and nothing else, so format 3 — which changes only `deliverables/` — copies that directory rather
 * than a whole home of transcripts, recordings and history. Every copy carries `format-backup.json`
 * saying which home it is of, the format the home was at, and which paths it holds; putting those paths
 * back and writing that format into `FORMAT` undoes the migration, which the next start then runs again.
 *
 * The copies are kept by count: the newest `AGENTBOX_FORMAT_BACKUP_KEEP` (default 3) of this home's,
 * and always the one the ledger names for its most recent migration. Only a directory named
 * `<time>-before-format-<n>` is one of these, and one whose marker names another home is that home's:
 * the backups directory also holds `agentbox backup`'s dated snapshots (their own count, backup.ts) and
 * whatever a person or a release script put there, and none of that is touched here.
 */

import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, normalize } from "node:path";
import { envNumber } from "../config.ts";
import { type BackupScope, type OpenedHome, openHome, readFormatLedger } from "../home-format.ts";
import { backupNow, backupRoot } from "./backup.ts";
import { amount } from "./doctor-cli.ts";
import { BLOBS_DIRNAME } from "./task-deliverables.ts";

/** The file in each copy saying what it is; its presence is also how a copy is told from a half-made one. */
export const FORMAT_BACKUP_MARKER = "format-backup.json";
/** The name `openHome` gives a copy (home-format.ts): the time, then the format it was taken before. */
const FORMAT_BACKUP_NAME = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-before-format-\d+$/;
/** How many of a home's copies are kept, floored at 1: the one before the latest migration is never let go. */
export const KEEP_FORMAT_BACKUPS = Math.max(1, Math.floor(envNumber("AGENTBOX_FORMAT_BACKUP_KEEP", 3)));

export interface FormatBackupMarker {
  /** The home the paths were copied from. */
  home: string;
  /** The format the home was at; write it into `FORMAT` after putting the paths back. */
  format: number;
  /** The paths copied, relative to the home; null when the whole home was. */
  paths: string[] | null;
  /** Named paths the home did not have: after putting the others back, remove these. */
  absent: string[];
}

const isKeptBlobs = (source: string): boolean => basename(source) === BLOBS_DIRNAME && basename(dirname(source)) === "deliverables";

/**
 * Copies what a migration changes, under `<root>/<stamp>`, built beside its name and renamed into place.
 * Bytes, never links: an entry the kept-files store shares by hard link becomes a file of its own here, so
 * nothing the live store does reaches the copy, and the shared `.blobs` (every entry already carries its
 * bytes) are left out, as the host's snapshot leaves them out.
 */
export function backupBeforeFormat(options: { home: string; root: string; stamp: string; scope: BackupScope }): string {
  const { home, root, stamp, scope } = options;
  const path = join(root, stamp);
  let absent: string[] = [];
  if (scope.paths === undefined) {
    backupNow({ stamp, from: home, to: root });
  } else {
    for (const relative of scope.paths) {
      if (isAbsolute(relative) || normalize(relative).split(/[\\/]/).includes("..")) throw new Error(`a migration may only name paths inside the home, not ${relative}`);
    }
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const partial = `${path}.partial`;
    rmSync(partial, { recursive: true, force: true });
    mkdirSync(partial, { mode: 0o700 });
    absent = scope.paths.filter(relative => !exists(join(home, relative)));
    for (const relative of scope.paths.filter(name => !absent.includes(name))) {
      mkdirSync(dirname(join(partial, relative)), { recursive: true });
      cpSync(join(home, relative), join(partial, relative), { recursive: true, dereference: false, filter: source => !isKeptBlobs(source) });
    }
    rmSync(path, { recursive: true, force: true });
    renameSync(partial, path);
  }
  const marker: FormatBackupMarker = { home, format: scope.format, paths: scope.paths === undefined ? null : [...scope.paths], absent };
  writeFileSync(join(path, FORMAT_BACKUP_MARKER), `${JSON.stringify(marker, null, 2)}\n`, { mode: 0o600 });
  chmodSync(path, 0o700);
  return path;
}

function exists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

/** Bytes under a path, not following links. */
export function bytesUnder(path: string): number {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat === undefined) return 0;
  if (!stat.isDirectory()) return stat.size;
  let bytes = 0;
  for (const name of readdirSync(path)) bytes += bytesUnder(join(path, name));
  return bytes;
}

export interface BackupEntry { name: string; path: string; bytes: number }

export interface BackupsPlan {
  /** This home's copies before a migration that the rule keeps, oldest first. */
  kept: BackupEntry[];
  /** Those it lets go, oldest first. */
  remove: BackupEntry[];
  /** `agentbox backup`'s dated snapshots: kept by their own count (backup.ts), not by this rule. */
  snapshots: BackupEntry[];
  /** Everything else: another home's copies, a release's, a person's. Never touched. */
  other: BackupEntry[];
}

function markerOf(path: string): FormatBackupMarker | undefined {
  try {
    return JSON.parse(readFileSync(join(path, FORMAT_BACKUP_MARKER), "utf8")) as FormatBackupMarker;
  } catch {
    return undefined;
  }
}

/**
 * What is in the backups directory, and what the rule would let go. Reads only. A copy before a migration
 * with no marker was written before there was one, of the whole home, and is counted as this home's.
 */
export function planBackups(options: { home: string; root: string; keep: number }): BackupsPlan {
  const plan: BackupsPlan = { kept: [], remove: [], snapshots: [], other: [] };
  let names: string[];
  try {
    names = readdirSync(options.root).sort();
  } catch {
    return plan;
  }
  const ours: BackupEntry[] = [];
  for (const name of names) {
    const path = join(options.root, name), entry = { name, path, bytes: bytesUnder(path) };
    const directory = lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
    if (directory && FORMAT_BACKUP_NAME.test(name) && [undefined, options.home].includes(markerOf(path)?.home)) ours.push(entry);
    else if (directory && /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}$/.test(name)) plan.snapshots.push(entry);
    else plan.other.push(entry);
  }
  const latest = readFormatLedger(options.home).findLast(line => line.backup !== undefined)?.backup;
  const newest = new Set(ours.slice(-Math.max(1, options.keep)).map(entry => entry.name));
  for (const entry of ours) (newest.has(entry.name) || entry.path === latest ? plan.kept : plan.remove).push(entry);
  return plan;
}

/** Lets go what the rule does not keep, saying each one and its size before it goes. */
export function pruneFormatBackups(options: { home: string; root: string; keep: number; log: (line: string) => void }): BackupEntry[] {
  const { remove } = planBackups(options);
  for (const entry of remove) {
    options.log(`home: removing ${entry.path} (${amount(entry.bytes)}), a copy from before an older format upgrade; the newest ${options.keep} are kept`);
    rmSync(entry.path, { recursive: true, force: true });
  }
  return remove;
}

/**
 * `openHome` as every command runs it (src/cli.ts): copies go to the backups directory, and once a start
 * has taken one, the older copies past the count go. A prune that fails is said and the start goes on.
 */
export function openInstallationHome(home: string, appVersion: string, log: (line: string) => void): OpenedHome {
  const root = backupRoot();
  const opened = openHome({ home, appVersion, log, backup: (stamp, scope) => backupBeforeFormat({ home, root, stamp, scope }) });
  if (opened.backup === undefined || !existsSync(root)) return opened;
  try {
    pruneFormatBackups({ home, root, keep: KEEP_FORMAT_BACKUPS, log });
  } catch (error) {
    log(`home: older format backups in ${root} could not be removed: ${error instanceof Error ? error.message : String(error)}`);
  }
  return opened;
}
