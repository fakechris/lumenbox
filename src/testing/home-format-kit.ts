/**
 * What the home-format tests share: the 0.4.9 home kept as files, scratch homes, and the command
 * line run as a person runs it.
 *
 * The tests live in three files because of what they cost, not what they test (INV-2932). The
 * ones that only call `openHome` take milliseconds; each one that starts the real command line
 * pays its whole start-up, a few seconds on CI, and a test file as a whole has the suite's
 * 30-second limit. Kept in one file, the slow half pushed the fast half past that limit.
 */
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { HOME_FORMAT_FILE } from "../home-format.ts";
import { tempDir } from "./temp-dir.ts";

export const FIXTURE = fileURLToPath(new URL("../fixtures/home-0.4.9", import.meta.url));
export const CLI = fileURLToPath(new URL("../cli.ts", import.meta.url));
export const at = () => new Date("2027-01-02T03:04:05.000Z");

type AfterHook = { after(fn: () => void): void };

export function scratch(t: AfterHook): string {
  const dir = tempDir("agentbox-home-format-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
/** A home from before the format number: it has content and no FORMAT file. */
export function oldHome(t: AfterHook): string {
  const home = join(scratch(t), "home");
  mkdirSync(join(home, "agents"), { recursive: true });
  writeFileSync(join(home, "config.json"), "{}\n");
  return home;
}
export const formatOf = (home: string) => readFileSync(join(home, HOME_FORMAT_FILE), "utf8");

/** The command line as a person runs it. `home` undefined leaves AGENTBOX_HOME unset, so the default is `<HOME>/.agentbox` — in a scratch HOME. */
export function cli(t: AfterHook, home: string | undefined, args: string[], userHome = scratch(t)): Promise<{ status: number | null; stdout: string; stderr: string; userHome: string }> {
  return new Promise(resolve => {
    const child = spawn(process.execPath, ["--experimental-transform-types", "--no-warnings", CLI, ...args], { stdio: ["ignore", "pipe", "pipe"], env: { PATH: process.env.PATH ?? "", HOME: userHome, ...(home !== undefined ? { AGENTBOX_HOME: home, AGENTBOX_TEST: "1" } : {}) } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", chunk => { stdout += String(chunk); });
    child.stderr.on("data", chunk => { stderr += String(chunk); });
    child.on("close", status => resolve({ status, stdout, stderr, userHome }));
  });
}
