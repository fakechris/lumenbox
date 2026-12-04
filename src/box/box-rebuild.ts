/**
 * Rebuild (INV-2732): a new container on the image the box runs now, its two volumes kept. For a
 * box whose system an agent broke — an `apt install` gone wrong, a library removed with sudo — the
 * container layer is the part worth throwing away, and the volumes are the part worth keeping.
 *
 * Not an update (box-update.ts): the image does not change, by id, even when a newer one is on this
 * machine, so there is nothing to go back to. The person is told what goes before anything happens,
 * a rebuild only happens once they confirm, and it refuses while a job is running, the way an update
 * waits for one. Turns in flight are the web server's to know; the CLI sees the box's jobs.
 */

import type { BoxStatus } from "./docker.ts";
import { BoxManager } from "./docker.ts";
import { type ImageState, imageState } from "./box-update.ts";
import { releaseBoxDown } from "./held-down.ts";
import { type Preflight, describePreflight, isQuiet, preflight, verifyBox } from "./preflight.ts";

/** Said before a rebuild does anything, every time: what it keeps and what it loses. */
export const REBUILD_KEEPS_AND_LOSES =
  "Rebuilding makes a new container from the image the box runs now. Kept: /home/box/work and " +
  "/home/box/.config, the box's two volumes — files, virtual environments and npm packages there, " +
  "browser logins. Lost: everything else — what was installed with apt or sudo, changes to the " +
  "system, files written outside those two directories, and whatever is running.";

export type RebuildOutcome = "no-box" | "busy" | "confirm" | "rebuilt" | "failed";

export interface RebuildResult {
  outcome: RebuildOutcome;
  detail: string;
  status?: BoxStatus;
}

export interface RebuildDeps {
  state: () => Promise<ImageState>;
  /** What a rebuild would destroy now; never throws (preflight.ts). */
  preflight: () => Promise<Preflight>;
  /** Recreate the box from `image`, an image id, keeping its volumes. */
  recreate: (image: string, onOutput: (line: string) => void) => Promise<BoxStatus>;
  /** Why the box that came back does not work, or nothing. */
  verify: () => Promise<string | undefined>;
  onOutput: (line: string) => void;
}

export async function rebuildBox(deps: RebuildDeps, options: { confirmed: boolean }): Promise<RebuildResult> {
  const before = await deps.state();
  if (before.runningId === undefined || before.runningId === "") return { outcome: "no-box", detail: "There is no box to rebuild. Start one with `agentbox box up`." };
  deps.onOutput(REBUILD_KEEPS_AND_LOSES);
  const findings = await deps.preflight();
  if (findings.runningJobs.length > 0) {
    return { outcome: "busy", detail: `${describePreflight(findings)}\n\nNot rebuilding while work is running: let it finish or stop it, then rebuild.` };
  }
  if (!options.confirmed) return { outcome: "confirm", detail: isQuiet(findings) ? "" : describePreflight(findings) };
  const image = before.runningRef ?? before.runningId;
  deps.onOutput(`recreating the box on ${image}; work and browser logins stay on their volumes`);
  let status: BoxStatus;
  try {
    status = await deps.recreate(before.runningId, deps.onOutput);
  } catch (error) {
    return { outcome: "failed", detail: `The box could not be recreated: ${error instanceof Error ? error.message : String(error)}` };
  }
  const broken = await deps.verify().catch((error: unknown) => (error instanceof Error ? error.message : String(error)));
  if (broken !== undefined) return { outcome: "failed", detail: `The box was rebuilt on ${image} but does not work: ${broken}`, status };
  return { outcome: "rebuilt", detail: `The box was rebuilt on ${image}.`, status };
}

/** `agentbox box rebuild`: the dependencies for a Docker box on this machine, and what to print. */
export async function rebuildFromCli(manager: BoxManager, confirmed: boolean, io: { out: (line: string) => void; err: (line: string) => void }): Promise<number> {
  const result = await rebuildBox({
    state: () => imageState(manager),
    preflight: () => manager.connect().then(preflight, (error: unknown) => ({ runningJobs: [], strayFiles: [], moreStrayFiles: false, unknown: error instanceof Error ? error.message : String(error) })),
    recreate: async (image, onOutput) => {
      releaseBoxDown(manager.config.containerName); // rebuilt means wanted running: the keeper may start it (INV-1550)
      return (await new BoxManager({ ...manager.config, image }).up({ recreate: true, onOutput })).status;
    },
    verify: async () => verifyBox(await manager.connect()),
    onOutput: io.out,
  }, { confirmed });
  if (result.outcome === "rebuilt") {
    io.out(result.detail);
    return 0;
  }
  if (result.outcome === "confirm") {
    if (result.detail !== "") io.out(result.detail);
    io.err("Re-run with --yes to rebuild.");
    return 1;
  }
  io.err(result.detail);
  return 1;
}

/**
 * What recreating the box would lose, as text, or undefined when it would lose nothing — for
 * `box up --recreate`. Best-effort by design: a box too broken to answer is a box somebody may well
 * be recreating in order to fix, and a preflight that refuses to look is not a reason to block the repair.
 */
export async function inspectBeforeRecreate(manager: BoxManager): Promise<string | undefined> {
  try {
    const findings = await preflight(await manager.connect());
    return isQuiet(findings) ? undefined : describePreflight(findings);
  } catch {
    return undefined;
  }
}
