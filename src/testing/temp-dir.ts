/**
 * Temporary directories for tests.
 *
 * A test that creates a temp directory and forgets to remove it leaves it
 * behind in the system temp dir forever: a suite that runs daily fills the
 * disk with thousands of empty leftovers that nobody can tell from real work.
 * `tempDir` hands out a directory and remembers it, so one
 * `useTempDirCleanup()` per test file removes everything that file created
 * when the file is done.
 *
 * The cleanup runs once, after the file's last test — not after each test.
 * A file may share one temp directory between its tests (a work folder a
 * later test still writes into), and removing it after each test would take
 * that directory away from the test that still needs it.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";

const created: string[] = [];

/** A temp directory that `useTempDirCleanup()` removes when the file ends. */
export function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  created.push(dir);
  return dir;
}

/** Remove every temp directory this file created. Call once per test file. */
export function useTempDirCleanup(): void {
  after(() => {
    for (const dir of created.splice(0)) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // Something inside may belong to another user — a box container writes
        // into the work folder it was given. The cleanup must not fail the
        // test run over a file it was never allowed to remove.
      }
    }
  });
}
