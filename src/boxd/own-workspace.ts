/**
 * A write the workspace refused because root left the file or a folder above it: `box-own` (docker/box/box-own) gives
 * that path back to box and the write is tried once more. Whether it may is decided there, not here; outside a box
 * image the helper does not exist and the refusal stands as it was.
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";

const HELPER = "/usr/local/sbin/box-own";

function giveBack(path: string): Promise<void> {
  if (!existsSync(HELPER)) return Promise.resolve();
  // What it answers does not matter: the second try says whether the path can be written now.
  return new Promise(done => { execFile("sudo", ["-n", HELPER, "path", path], { timeout: 10_000 }, () => done()); });
}

export async function writable<T>(path: string, write: () => Promise<T>, repair: (path: string) => Promise<void> = giveBack): Promise<T> {
  try {
    return await write();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "EACCES" && code !== "EPERM") throw error;
    await repair(path);
    return write();
  }
}
