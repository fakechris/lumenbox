/**
 * How a machine's native environment is started as a box (INV-438, INV-1697): the same box daemon
 * the container runs, headless, with a token of its own, the work directory and the granted roots.
 * One home for the daemon's environment, so `agentbox host up` (the person's own machine), an
 * organisation's node (`agentbox node run`) and the desktop app (INV-2393) start exactly the same thing.
 */

import { join, resolve } from "node:path";
import type { Repository } from "../host/bundles.ts";
import { minimalEnv } from "../host/minimal-env.ts";
import { loginPath } from "../host/agent-shell.ts";

/**
 * What the daemon reads of the environment it is started from besides `minimalEnv` (INV-2408): its own
 * settings (`BOXD_*` limits and paths, its crash log), the relay its commands' connections go through, the
 * installation's home, and the person's ssh-agent socket, which it reads only to hide from every command.
 * Nothing else: on macOS a command an agent runs can read the environment the daemon started with
 * (docs/06), so a model key or the app's own token in the caller's environment is not handed on.
 */
const DAEMON_VARIABLES = ["BOX_CRASH_LOG", "AGENTBOX_EGRESS_RELAY", "AGENTBOX_EGRESS_TOKEN", "AGENTBOX_NETWORK_EVENTS", "AGENTBOX_HOME", "SSH_AUTH_SOCK"];

/** How one headless daemon is started: where it listens, its token, its work directory and roots. */
export interface HeadlessBoxd { bind: string; port: number; token: string; workDir: string; repositories: readonly Repository[]; repositoriesFile?: string; screen?: boolean; path?: string }

/**
 * The daemon's environment: headless, bound to `bind` only, files and commands limited to the roots.
 * Built, not inherited (INV-2408): `minimalEnv` of `base`, the daemon's own variables of it, and what is
 * set here. `PATH` is the one its commands run with: the login shell's, read once (agent-shell.ts), unless `path` names it.
 * `screen` opens the machine's own screen to the computer tool (INV-1707): an organisation node's
 * choice only (`node run --screen`); `host up` never passes it, and a value inherited from the
 * caller's environment is dropped, so nothing opens a screen by accident.
 */
export async function headlessBoxdEnv(base: NodeJS.ProcessEnv, input: HeadlessBoxd): Promise<NodeJS.ProcessEnv> {
  const own = Object.entries(base).filter(([name, value]) => value !== undefined && ((name.startsWith("BOXD_") && name !== "BOXD_NATIVE_SCREEN" && name !== "BOXD_REPOSITORIES_FILE") || DAEMON_VARIABLES.includes(name)));
  return {
    ...minimalEnv(base),
    ...Object.fromEntries(own),
    PATH: input.path ?? (await loginPath(base)),
    ...(input.screen === true ? { BOXD_NATIVE_SCREEN: "1" } : {}),
    BOXD_HEADLESS: "1",
    BOXD_BIND: input.bind,
    BOXD_PORT: String(input.port),
    BOXD_TOKEN: input.token,
    AGENTBOX_WORK_DIR: input.workDir,
    BOXD_JOBS_DIR: join(input.workDir, ".jobs"),
    BOXD_TEACH_DIR: join(input.workDir, "teach-sessions"),
    BOXD_REPOSITORIES: JSON.stringify(input.repositories),
    // The desktop app's daemon reads its roots from a file it re-reads, so a folder connected later is seen without a restart (INV-2393).
    ...(input.repositoriesFile !== undefined ? { BOXD_REPOSITORIES_FILE: input.repositoriesFile } : {}),
    DISPLAY: "",
  };
}

/**
 * Where the built daemon sits under the package root: `npm run build:boxd` writes it there, and
 * electron-builder's `files` packs it at the same place in the installed app (Resources/app/, no
 * asar), so one path serves a checkout and the app (INV-2390). `scripts/release-check.mjs` reads it
 * off the packaged app.
 */
export const BOXD_BUNDLE = "docker/box/boxd.cjs";

/** The daemon, from the directory of the module that asks: src/ in a checkout and in the app, dist/ when bundled. */
export function boxdBundle(moduleDir: string): string {
  return resolve(moduleDir, "..", BOXD_BUNDLE);
}

/** What the person is told when the daemon is not there, wherever they started it (`host up`, an organisation node). */
export function missingBoxd(path: string): string {
  return `no box daemon at ${path}, so this computer's native environment cannot start. In a source checkout, \`npm run build:boxd\` builds it; an installed app without it is a broken build: install the release again.`;
}
