/**
 * Updating a box to the image this app expects, in one place (INV-1538, docs/12).
 *
 * A box's data is not in its container: what agents made is on the `work` volume, browser logins
 * on `config`, and the host's own state never enters the box. So an update is a recreate from the
 * new image with the volumes kept — Grok Bot's "Apply update" is the same move. What makes it safe
 * is the order around the recreate: wait for work in flight, recreate (pulling the image if this
 * machine does not have it), check the box that came back, and go back to the image it had if the
 * check fails. The CLI and the app's Settings → Boxes both run this function; neither has its own.
 *
 * A backup of the volumes is available and off by default: the volumes are not touched by an update,
 * so copying them every time only costs time and disk.
 */

import type { DockerRunner } from "./box-network.ts";
import type { BoxStatus } from "./docker.ts";
import { join } from "node:path";
import { agentboxHome } from "../config.ts";
import { BOX_IMAGE_REPO, BoxManager, docker, RecreateRefusedError } from "./docker.ts";
import { packagedBox } from "../host/build-info.ts";
import { inspectImagePlatformProblem } from "./image-platform.ts";
import { BOXD_PROTOCOL, BOXD_PROTOCOL_MIN, boxCompatibility, type HealthResult } from "../protocol/index.ts";

export interface ImageState {
  compatibility?: ReturnType<typeof boxCompatibility>;
  /** The image reference the box was created from, e.g. fakechris/lumenbox:0.3.7; absent with no box. */
  runningRef?: string;
  runningId?: string;
  /**
   * The box's container itself. A recreate that failed left the box untouched only if this is the same after: the
   * image id is not enough, since `--recreate` on the image it already runs replaces the container with one of the same image.
   */
  containerId?: string;
  /** The reference this app runs its box on. */
  expectedRef: string;
  expectedVersion?: string;
  runningVersion?: string;
  ahead?: boolean;
  expectedId?: string;
  /** The box runs something other than what this app expects: a different tag, or the same tag rebuilt. */
  available: boolean;
  /**
   * The expected image cannot be started from this machine as it is, so the update pulls it first:
   * it is not here yet, or it is here under that name but made for another platform than this
   * Docker server runs — which a release run on this machine leaves behind (INV-2896).
   */
  needsPull: boolean;
}

export async function imageState(manager: BoxManager, run: DockerRunner = docker): Promise<ImageState> {
  const expectedRef = manager.config.image;
  const running = await run(["inspect", "--format", "{{.Config.Image}}|{{.Image}}|{{.Id}}", manager.config.containerName], 20_000).catch(() => undefined);
  const expectedId = await run(["image", "inspect", "--format", "{{.Id}}", expectedRef], 20_000).catch(() => undefined);
  // The tag being here is not enough: an image for another platform cannot start, and is no more "ready" than a missing one.
  const needsPull = expectedId === undefined || await inspectImagePlatformProblem(run, expectedRef) !== undefined;
  if (running === undefined) return { expectedRef, ...(expectedId !== undefined ? { expectedId } : {}), available: false, needsPull };
  const [recorded = "", runningId = "", containerId = ""] = running.split("|");
  // A box that went back is recorded by image id; name it by a tag of that image when it has one.
  const tags = recorded.startsWith("sha256:") ? await run(["image", "inspect", "--format", "{{join .RepoTags \",\"}}", runningId], 20_000).catch(() => "") : "";
  const runningRef = tags.split(",").find(tag => tag !== "") ?? recorded;
  // The id decides when the expected image is here: the same tag rebuilt is an update, and a box
  // recorded by id that runs the expected image is not.
  const available = expectedId !== undefined ? runningId !== expectedId : runningRef !== expectedRef;
  return { runningRef, runningId, ...(containerId !== "" ? { containerId } : {}), expectedRef, ...(expectedId !== undefined ? { expectedId } : {}), available, needsPull };
}

/** A different image is an option in Settings. Only a proven protocol gap needs attention. */
export function updateAdvice(state: ImageState, health?: Pick<HealthResult, "protocol" | "protocolMin" | "capabilities">): ImageState {
  const compatibility = boxCompatibility(health, BOXD_PROTOCOL_MIN, BOXD_PROTOCOL);
  // A previous App may be reopened after the user has already updated the Box.
  // Only compare versions for the official packaged recommendation, never a custom pin.
  const ahead = Boolean(state.expectedVersion && state.runningVersion &&
    /^\d+\.\d+\.\d+$/.test(state.runningVersion) &&
    state.runningVersion.localeCompare(state.expectedVersion, "en", { numeric: true }) > 0);
  return { ...state, compatibility, ahead, available: state.available && !ahead && compatibility !== "upgrade-app" };
}

export function needsBoxUpgrade(state: ImageState | undefined): boolean {
  return state?.available === true && state.compatibility === "upgrade-box";
}

export async function managedImageState(manager: BoxManager): Promise<ImageState> {
  const state = await imageState(manager);
  const pin = packagedBox();
  if (pin && state.expectedRef === `${BOX_IMAGE_REPO}@${pin.digest}`) state.expectedVersion = pin.version;
  if (!state.runningId) return state;
  const health = await manager.connect().then(client => client.health()).catch(() => undefined);
  if (state.runningRef?.startsWith(`${BOX_IMAGE_REPO}@`)) state.runningVersion = health?.build?.version;
  return updateAdvice(state, health);
}

export type UpdateOutcome = "current" | "waiting" | "updated" | "rolled_back" | "failed";

export interface UpdateResult {
  outcome: UpdateOutcome;
  detail: string;
  /** What was still running, when the outcome is waiting. */
  busy?: string[];
  status?: BoxStatus;
}

export interface UpdateDeps {
  state: () => Promise<ImageState>;
  /** What an update would interrupt now: turns in flight, background jobs. Empty means go. */
  busy: () => Promise<string[]>;
  /** Recreate the box from `image` (an image id when going back), keeping its volumes. */
  recreate: (image: string | undefined, onOutput: (line: string) => void) => Promise<BoxStatus>;
  /** Why the box that came back does not work, or nothing. */
  verify: () => Promise<string | undefined>;
  backup?: () => Promise<string[]>;
  onOutput: (line: string) => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/**
 * Whether an update backs the volumes up unless told otherwise: no, for the reason above. The one
 * default: the server says it to both pages, and a request that does not say applies it (INV-1906 —
 * the rebuilt page had its own, the opposite one, and every update spent two minutes and a gigabyte).
 */
export const BACKUP_BY_DEFAULT = false;

export interface UpdateOptions {
  /** Recreate even when the box already runs the expected image (`box up --recreate`). */
  force?: boolean;
  /** Wait for work in flight to finish instead of answering "waiting". */
  whenIdle?: boolean;
  /** Update now, interrupting work in flight: a person confirmed it (INV-1551). */
  interrupt?: boolean;
  maxWaitMs?: number;
  pollMs?: number;
  backup?: boolean;
  /**
   * Called once, just before the container is first touched — after any wait for idle and any
   * backup. Until then nothing has changed the box, so whoever watches it keeps watching (INV-2953).
   */
  beforeRecreate?: () => void;
}

export async function applyUpdate(deps: UpdateDeps, options: UpdateOptions = {}): Promise<UpdateResult> {
  const say = deps.onOutput;
  const sleep = deps.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const now = deps.now ?? Date.now;
  const before = await deps.state();
  if (before.compatibility === "upgrade-app") return { outcome: "failed", detail: "The box needs a newer app. Update the app before changing the box." };
  if (before.ahead && !options.force) return { outcome: "current", detail: "The running Box is newer than this app’s recommendation. Keeping it." };
  if (!before.available && !options.force) return { outcome: "current", detail: `The box already runs ${before.expectedRef}.` };

  const retained = before.ahead ? before.runningId : undefined;
  if (before.ahead && !retained) return { outcome: "failed", detail: "Cannot identify the newer Box image to keep." };
  const target = retained ?? before.expectedRef;
  let busy = options.interrupt ? [] : await deps.busy();
  if (busy.length > 0) {
    if (!options.whenIdle) return { outcome: "waiting", detail: "Work is in progress, so the box was not updated. Wait for it to finish, or choose Update now, which interrupts it.", busy };
    const until = now() + (options.maxWaitMs ?? 2 * 60 * 60_000);
    say(`waiting for work in progress to finish: ${busy.join("; ")}`);
    while (busy.length > 0 && now() < until) {
      await sleep(options.pollMs ?? 30_000);
      busy = await deps.busy();
    }
    if (busy.length > 0) return { outcome: "waiting", detail: "Work was still in progress when the wait ran out.", busy };
  }

  if (options.backup && deps.backup !== undefined) {
    say("backing up the box's volumes first");
    for (const file of await deps.backup()) say(`  ${file}`);
  }

  say(`${!retained && before.needsPull ? "pulling and " : ""}recreating the box on ${target}; work and browser logins stay on their volumes`);
  let status: BoxStatus;
  options.beforeRecreate?.();
  try {
    status = await deps.recreate(retained, say);
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    if (error instanceof RecreateRefusedError) return { outcome: "failed", detail: `${why} The existing box was left untouched.` };
    // Nothing to go back to when it never left: the pull that failed comes before the old
    // container is removed (INV-2801), so a recreate error usually leaves the working box in place.
    // Untouched is the same container, not the same image: a forced recreate on the image it runs
    // removes the old one and makes one of the same image, which may be the one that failed (INV-2822).
    const after = await deps.state().catch(() => undefined);
    if (after?.containerId !== undefined && after.containerId === before.containerId) {
      return { outcome: "failed", detail: `${why} The existing box was left untouched.` };
    }
    return goBack(deps, before, `the new box could not be created: ${why}`);
  }
  say("checking the box that came back");
  // A box that cannot even be connected to is the broken box the rollback is for, not an error.
  const broken = await deps.verify().catch((error: unknown) => error instanceof Error ? error.message : String(error));
  if (broken === undefined) return { outcome: "updated", detail: `The box now runs ${target}.`, status };
  return goBack(deps, before, `the updated box does not work: ${broken}`);
}

/** Back to the image the box ran before, by id: always on this machine, unlike a `:previous` tag. */
async function goBack(deps: UpdateDeps, before: ImageState, why: string): Promise<UpdateResult> {
  deps.onOutput(why);
  if (before.runningId === undefined || before.runningId === "") return { outcome: "failed", detail: `${why}. There was no box before, so there is nothing to go back to.` };
  deps.onOutput(`going back to the image it had (${before.runningRef ?? before.runningId.slice(7, 19)})`);
  try {
    const status = await deps.recreate(before.runningId, deps.onOutput);
    const stillBroken = await deps.verify();
    if (stillBroken !== undefined) return { outcome: "failed", detail: `${why}; going back did not help either: ${stillBroken}` };
    return { outcome: "rolled_back", detail: `${why}. The box is back on the image it had; the new one is still broken.`, status };
  } catch (error) {
    return { outcome: "failed", detail: `${why}; going back failed too: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/** The dependencies for a Docker box this machine runs, shared by the CLI and the web server. */
export function dockerUpdateDeps(manager: BoxManager, extra: { busy: () => Promise<string[]>; verify: () => Promise<string | undefined>; onOutput: (line: string) => void }): UpdateDeps {
  return {
    state: () => managedImageState(manager),
    busy: extra.busy,
    recreate: async (image, onOutput) => (await new BoxManager(image === undefined ? manager.config : { ...manager.config, image }).up({ recreate: true, onOutput })).status,
    verify: extra.verify,
    backup: () => manager.backupVolumes(join(agentboxHome(), "backups", `${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}-volumes`)),
    onOutput: extra.onOutput,
  };
}

/**
 * Reset: the box made new, its volumes too — what agents made and every browser login go. A
 * different act from an update, and only ever asked for by name.
 */
export async function resetBox(manager: BoxManager, onOutput: (line: string) => void): Promise<BoxStatus> {
  onOutput(`removing ${manager.config.containerName} and its volumes`);
  await manager.down({ remove: true });
  for (const volume of ["work", "config"]) {
    const name = `${manager.config.containerName}-${volume}`;
    // A volume that will not go means the reset did not happen: say so rather than start a box on the old data.
    await docker(["volume", "rm", "--force", name], 60_000).catch(error => { throw new Error(`could not remove ${name}, so the box was not reset: ${error instanceof Error ? error.message : String(error)}`); });
  }
  return (await manager.up({ recreate: true, onOutput })).status;
}
