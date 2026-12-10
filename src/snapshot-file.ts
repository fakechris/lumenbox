/**
 * Replacing a whole file so that a reader finds the old one or the new one, never half (INV-2848).
 *
 * A snapshot is a file rewritten whole on every save: the configuration, a store's JSON, a state
 * ledger being compacted. Written over itself in place, a save that is cut short leaves it empty
 * or half, and the next start reads nothing where there were settings. `writeSnapshot` writes the
 * new text to a file beside the old one, has the disk take it, and renames it over the old one;
 * the rename is the only moment the name changes hands, and a stop before it leaves the old file
 * as it was.
 *
 * The other half is what a save does when the file it is about to replace cannot be read. Saving
 * over it would put defaults where a person's settings still were, damaged but repairable, so
 * `setAside` moves it to a name beside it first; nothing here deletes such a file.
 *
 * It uses the file system and nothing else of ours, so anything may import it.
 */
import { closeSync, existsSync, fchmodSync, fsyncSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeSync } from "node:fs";

/** The two steps a write can stop at, replaceable so a test can stop it there. */
export type SnapshotIo = { write(fd: number, text: string): void; rename(from: string, to: string): void };

const nodeIo: SnapshotIo = {
  write: (fd, text) => {
    const bytes = Buffer.from(text, "utf8");
    // One call may take fewer bytes than it was given; the rest is written until none is left.
    for (let done = 0; done < bytes.length; ) done += writeSync(fd, bytes, done, bytes.length - done);
  },
  rename: renameSync,
};

let serial = 0;

/**
 * Makes `path` hold `text`, whole. `mode` is the mode the file ends with; left out, the file keeps
 * the mode it has, or gets the default for a new file. The directory must exist. On any failure the
 * file at `path` is untouched, the half-written file beside it is removed, and the error is thrown.
 */
export function writeSnapshot(path: string, text: string, mode?: number, io: SnapshotIo = nodeIo): void {
  serial += 1;
  const temp = `${path}.${process.pid}.${serial}.tmp`;
  const kept = mode ?? modeOf(path);
  const fd = openSync(temp, "w", kept ?? 0o666);
  try {
    try {
      if (kept !== undefined) fchmodSync(fd, kept); // the mode given at open is cut by the umask
      io.write(fd, text);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    io.rename(temp, path);
  } catch (error) {
    try {
      unlinkSync(temp);
    } catch {
      // Already renamed or never made: there is nothing beside the file to remove.
    }
    throw error;
  }
}

function modeOf(path: string): number | undefined {
  try {
    return statSync(path).mode & 0o777;
  } catch {
    return undefined;
  }
}

/** The file's content as a JSON object; "absent" when there is no file, "unreadable" when it is there and is not one. */
export function readJsonObject(path: string): Record<string, unknown> | "absent" | "unreadable" {
  if (!existsSync(path)) return "absent";
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : "unreadable";
  } catch {
    return "unreadable";
  }
}

/**
 * Moves a file that could not be read to a name beside it and says so, so a save may write a new
 * one without destroying what a person could still repair. Returns the new name; undefined when
 * there was no file to move.
 */
export function setAside(path: string, onWarn: (message: string) => void = message => console.error(message), now: Date = new Date()): string | undefined {
  if (!existsSync(path)) return undefined;
  const stamp = now.toISOString().replace(/[:.]/g, "-");
  let aside = `${path}.unreadable-${stamp}`;
  for (let n = 2; existsSync(aside); n++) aside = `${path}.unreadable-${stamp}-${n}`;
  renameSync(path, aside);
  onWarn(`${path} could not be read and was not overwritten: it is kept as ${aside}, and a new file was started beside it`);
  return aside;
}
