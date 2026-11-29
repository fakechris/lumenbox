/**
 * What an agent may reach on this computer (本机), decided in one place (INV-2393, docs/96 §9).
 *
 * The person connects folders in the desktop app, one agent at a time, with the system folder
 * picker (this-computer.ts keeps the list). The native-environment daemon the app runs is given the
 * union of every agent's folders as its roots, because it is one process for the whole computer; so
 * the daemon alone cannot tell Ada's folder from Bob's. `localAccess` is the check that can: the
 * host calls it before any call made for an agent reaches the daemon (INV-2394's tools), and a call
 * it refuses is never sent.
 *
 * In order, a call is refused when:
 *   - the switch "let agents use this computer" is off (the folders are kept, nothing is reached);
 *   - the computer is not online (the app is closed, or its daemon is not running);
 *   - it would run a command and no person is there to see it (a scheduled routine);
 *   - the path is not inside a folder connected for this agent — another agent's folder included;
 *   - the path is a credential file: `.env` files, keys and certificates are not read or written
 *     inside a connected folder, by default (`SECRET_FILE_PATTERNS`, the one list);
 *   - it would change something in a folder connected read-only.
 *
 * Paths are compared as the filesystem resolves them (realpath, the daemon's own rule), so a link
 * inside a connected folder that points out of it is outside.
 */

import { homedir } from "node:os";
import { basename, resolve, sep } from "node:path";
import { realOrResolved } from "../boxd/headless.ts";
import { CREDENTIAL_READS_UNDER_HOME, ENGINE_HOMES_UNDER_HOME } from "./host-sandbox.ts";

export type LocalMode = "ro" | "rw";

/** One folder connected for one agent: who connected it and when, and whether the agent may change it. */
export interface LocalGrant {
  id: string;
  agentId: string;
  /** Absolute, as the system folder picker returned it. */
  path: string;
  mode: LocalMode;
  connectedBy: string;
  connectedAt: string;
  /** When the mode last changed, if it has. */
  changedAt?: string;
}

/** What a call does: read a file or a listing, change one, or run a command whose working directory is `path`. */
export type LocalAccessKind = "read" | "write" | "run";

export type LocalRefusal = "off" | "offline" | "routine" | "outside" | "secret" | "read-only";

export type LocalVerdict = { ok: true; grant: LocalGrant } | { ok: false; code: LocalRefusal; reason: string };

/**
 * The files an agent does not read or write inside a connected folder, by default: environment
 * files, private keys, certificates and key stores. Matched on the file's name, and on any folder
 * in the path for the two that are folders. A template of an environment file (`.env.example`,
 * `.env.sample`, `.env.template`) is not a secret and is read.
 */
export const SECRET_FILE_PATTERNS: readonly string[] = [
  ".env", ".env.*", "*.pem", "*.key", "*.p12", "*.pfx", "*.crt", "*.cer", "*.der", "*.keystore", "*.jks",
  "id_rsa*", "id_dsa*", "id_ecdsa*", "id_ed25519*", ".ssh/", ".gnupg/",
];

const ENV_TEMPLATE = /^\.env\.(example|sample|template)$/;

function globToRegExp(glob: string): RegExp {
  return new RegExp(`^${glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`);
}

const FILE_PATTERNS = SECRET_FILE_PATTERNS.filter(pattern => !pattern.endsWith("/")).map(globToRegExp);
const FOLDER_PATTERNS = SECRET_FILE_PATTERNS.filter(pattern => pattern.endsWith("/")).map(pattern => pattern.slice(0, -1));

/** Whether a path names a credential file, or sits in a credential folder, by `SECRET_FILE_PATTERNS`. */
export function isSecretPath(path: string): boolean {
  const parts = resolve(path).split(sep).filter(part => part !== "");
  if (parts.some(part => FOLDER_PATTERNS.includes(part))) return true;
  const name = basename(path);
  if (ENV_TEMPLATE.test(name)) return false;
  return FILE_PATTERNS.some(pattern => pattern.test(name));
}

function inside(target: string, base: string): boolean {
  return target === base || target.startsWith(base.endsWith(sep) ? base : `${base}${sep}`);
}

/** The agent's connected folder that holds `path`, the innermost when two do. */
function holder(grants: readonly LocalGrant[], agentId: string, path: string): LocalGrant | undefined {
  const target = realOrResolved(path);
  return grants
    .filter(grant => grant.agentId === agentId && inside(target, realOrResolved(grant.path)))
    .sort((a, b) => realOrResolved(b.path).length - realOrResolved(a.path).length)[0];
}

/**
 * Whether this call, for this agent, may reach this computer; the reason in words when it may not.
 * `online` is whether the daemon is running now; `unattended` is a call nobody is waiting on (a
 * scheduled routine).
 */
export function localAccess(
  state: { enabled: boolean; grants: readonly LocalGrant[] },
  input: { agentId: string; path: string; kind: LocalAccessKind; online: boolean; unattended?: boolean }
): LocalVerdict {
  if (!state.enabled) return { ok: false, code: "off", reason: "The person turned off agents' use of this computer. Their connected folders are kept; nothing on this computer is reachable until they turn it on again." };
  if (!input.online) return { ok: false, code: "offline", reason: "This computer is not online: the LumenBox app there is closed, or it is not running agents' work on it right now." };
  if (input.kind === "run" && input.unattended === true) return { ok: false, code: "routine", reason: "A scheduled routine does not run commands on this computer: nobody is there to see them. It can run them in the sandbox." };
  const grant = holder(state.grants, input.agentId, input.path);
  if (grant === undefined) {
    return { ok: false, code: "outside", reason: `${input.path} is not in a folder connected for this agent. Ask the person to connect it; only they can, with the folder picker in the LumenBox app on this computer.` };
  }
  if (input.kind !== "run" && isSecretPath(input.path)) return { ok: false, code: "secret", reason: `${input.path} is a credential file (.env files, keys and certificates are not read inside connected folders).` };
  if (input.kind === "write" && grant.mode === "ro") return { ok: false, code: "read-only", reason: `${grant.path} is connected read-only. Changing anything in it needs the person to allow changes to that folder.` };
  return { ok: true, grant };
}

export type FolderRefusal = "not-absolute" | "root" | "home" | "above-home" | "credentials" | "installation";

/**
 * Why a folder the picker returned may not be connected, or undefined when it may: never the root
 * of the disk, the home folder or anything that holds it, a credential or engine-login folder (the
 * host sandbox's own lists), or the installation's home with everything LumenBox keeps in it.
 */
export function folderRefusal(path: string, places: { home?: string; installationHome: string }): FolderRefusal | undefined {
  if (!path.startsWith("/")) return "not-absolute";
  const target = realOrResolved(path);
  const home = realOrResolved(places.home ?? homedir());
  if (target === sep) return "root";
  if (target === home) return "home";
  if (inside(home, target)) return "above-home";
  const installation = realOrResolved(places.installationHome);
  if (inside(target, installation) || inside(installation, target)) return "installation";
  const guarded = [...CREDENTIAL_READS_UNDER_HOME, ...ENGINE_HOMES_UNDER_HOME].map(entry => realOrResolved(resolve(home, entry)));
  if (guarded.some(entry => inside(target, entry) || inside(entry, target))) return "credentials";
  return undefined;
}
