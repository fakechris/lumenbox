/**
 * A box without a desktop, and the directories it may touch (INV-438, docs/50 G5).
 *
 * The product decision of 2026-09-10: the person's own Mac is not a "project" but an
 * Environment — a box with a shell and files and no screen. boxd runs there natively with
 * BOXD_HEADLESS=1: nothing that needs X is started, and every route that would need it
 * answers 409 with a sentence instead of a stack trace. The "local project" is not a new
 * thing either: it is Claude Tag's Repositories, a bundle entry `{path, mode}` that the
 * host writes into BOXD_REPOSITORIES at start and this file enforces on every file read,
 * write and listing. Outside the roots is refused, and said.
 *
 * Pure: the environment is parsed once, the checks take a path and a mode.
 */

import { lstatSync, readFileSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";

export interface Repository {
  path: string;
  mode: "ro" | "rw";
}

/** `BOXD_REPOSITORIES` is JSON: `[{"path": "/Users/me/proj", "mode": "rw"}, …]`. */
export function parseRepositories(raw: string | undefined): Repository[] {
  if (raw === undefined || raw.trim() === "") return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((entry): entry is { path: string; mode?: string } => typeof entry?.path === "string" && entry.path !== "")
      .map(entry => ({ path: resolve(entry.path), mode: entry.mode === "ro" ? "ro" : "rw" }) as Repository);
  } catch {
    return [];
  }
}

/**
 * The roots from the environment, read again whenever they may have changed (INV-2393).
 * `BOXD_REPOSITORIES_FILE` names a file holding the same JSON as `BOXD_REPOSITORIES`, which the
 * desktop app rewrites when the person connects or disconnects a folder: the daemon sees it on the
 * next call, without a restart. A file that cannot be read, or reads as no roots, falls back to the
 * work directory alone — never to "unrestricted", which is what no roots means for a container.
 */
export function rootsFrom(env: { BOXD_REPOSITORIES?: string; BOXD_REPOSITORIES_FILE?: string; AGENTBOX_WORK_DIR?: string }): () => Roots {
  const file = env.BOXD_REPOSITORIES_FILE;
  if (file === undefined || file === "") {
    const fixed = new Roots(parseRepositories(env.BOXD_REPOSITORIES));
    return () => fixed;
  }
  const floor = (): Repository[] => [{ path: resolve(env.AGENTBOX_WORK_DIR || "/nonexistent-work-dir"), mode: "rw" }];
  let seen = "";
  let roots = new Roots(floor());
  return () => {
    let stamp = "missing";
    try {
      const stat = statSync(file);
      stamp = `${stat.mtimeMs}:${stat.size}:${stat.ino}`;
    } catch {
      // Read as missing below.
    }
    if (stamp === seen) return roots;
    seen = stamp;
    let parsed: Repository[] = [];
    try {
      parsed = parseRepositories(readFileSync(file, "utf8"));
    } catch {
      parsed = [];
    }
    roots = new Roots(parsed.length > 0 ? parsed : floor());
    return roots;
  };
}

/**
 * The roots a box may touch. Empty means unrestricted — the Docker box, whose whole
 * filesystem is the agent's. `realpath` on both sides, because a symlink inside a root
 * that points out of it is the obvious way past a prefix check.
 */
export class Roots {
  /** `narrow`: made by `narrowed`, so restricted even when nothing is left — no roots there means none, never everything. */
  constructor(private readonly repositories: readonly Repository[], private readonly narrow = false) {}

  get restricted(): boolean {
    return this.narrow || this.repositories.length > 0;
  }

  list(): Repository[] {
    return this.repositories.map(entry => ({ ...entry }));
  }

  /**
   * These roots seen through what one call asks for (INV-2394): only the requested folders that sit
   * inside a root, read-only unless both say rw. It only takes away — a folder no root holds is
   * dropped, never added — so the host can confine one agent's command to that agent's own folders
   * when the daemon holds every agent's.
   */
  narrowed(requested: readonly Repository[]): Roots {
    if (!this.restricted) return new Roots(requested.map(entry => ({ path: resolve(entry.path), mode: entry.mode === "rw" ? "rw" : "ro" })), true);
    const kept: Repository[] = [];
    for (const entry of requested) {
      if (typeof entry?.path !== "string" || entry.path === "") continue;
      const target = realOrResolved(entry.path);
      const holder = this.repositories.find(root => {
        const base = realOrResolved(root.path);
        return target === base || target.startsWith(base.endsWith(sep) ? base : `${base}${sep}`);
      });
      if (holder !== undefined) kept.push({ path: target, mode: entry.mode === "rw" && holder.mode === "rw" ? "rw" : "ro" });
    }
    return new Roots(kept, true);
  }

  /** Why a path may not be used this way, or undefined when it may. */
  refusal(path: string, mode: "ro" | "rw"): string | undefined {
    if (!this.restricted) return undefined;
    let target: string;
    try {
      target = realOrResolved(path);
    } catch (error) {
      return `${path} cannot be resolved (${error instanceof Error ? error.message : String(error)}), so it is refused.`;
    }
    for (const root of this.repositories) {
      const base = realOrResolved(root.path);
      const inside = target === base || target.startsWith(base.endsWith(sep) ? base : `${base}${sep}`);
      if (!inside) continue;
      if (mode === "rw" && root.mode === "ro") {
        return `${path} is inside ${root.path}, which this box may only read. Writing there needs the repository granted rw in the box's bundle.`;
      }
      return undefined;
    }
    return `${path} is outside the directories this box may touch (${this.repositories.map(r => `${r.path} ${r.mode}`).join(", ")}). Ask the person to add it to the box's bundle.`;
  }
}

/**
 * A path as the filesystem resolves it: the real path, or for one that does not exist yet its nearest existing ancestor's plus the rest.
 * A link whose target does not exist is judged by that target, not by where the link sits: writing through it creates the target.
 */
export function realOrResolved(path: string, hops = 0): string {
  const absolute = resolve(path);
  try {
    return realpathSync(absolute);
  } catch {
    // A path that does not exist yet (a file about to be written): judge it by its
    // nearest existing ancestor, so a symlinked parent still cannot escape.
    let probe = absolute;
    let rest = "";
    for (let i = 0; i < 64; i++) {
      if (lstatSync(probe, { throwIfNoEntry: false })?.isSymbolicLink()) {
        if (hops >= 40) throw new Error(`${absolute} goes through too many symbolic links`);
        return realOrResolved(`${resolve(realpathSync(dirname(probe)), readlinkSync(probe))}${rest}`, hops + 1);
      }
      const parent = resolve(probe, "..");
      if (parent === probe) return absolute;
      rest = `${sep}${probe.slice(parent.length + 1)}${rest}`;
      probe = parent;
      try {
        return `${realpathSync(probe)}${rest}`;
      } catch {
        // Keep climbing.
      }
    }
    return absolute;
  }
}

/** The routes a desktop-less box cannot serve, and what it says instead. */
export const DESKTOP_ROUTE = /^(GET|POST) \/(computer|browser|displays|record|recordings|clipboard|teach|xwatchdog)(\/|$)/;

/** What a node's open screen serves (INV-1707, native-screen.ts): the computer tool, and the desktop routes a takeover uses. */
const SCREEN_ROUTE = /^(GET|POST) \/(computer|displays)(\/|$)/;

export function headlessRefusal(route: string, screen = false): string | undefined {
  if (!DESKTOP_ROUTE.test(route)) return undefined;
  if (screen && SCREEN_ROUTE.test(route)) return undefined;
  if (screen) return "This box's screen is the machine's own: the computer tool works on it, and nothing else that needs a desktop does. There is no browser tool, recording, clipboard or teaching here; use computer, bash and the file tools.";
  return "This box has no desktop: it is the person's own machine, running headless. Use bash and the file tools; there is no screen, no browser and no recording here.";
}
