/**
 * This computer (本机): the one list of folders connected for agents, the switch that lets agents
 * use this computer at all, and what the native-environment daemon is given (INV-2393).
 *
 * `<home>/this-computer.json`, format 1, mode 0600, written whole and renamed into place:
 *
 *     { "format": 1, "enabled": false, "grants": [ { id, agentId, path, mode, connectedBy, connectedAt, changedAt? } ] }
 *
 * A grant is one folder for one agent (local-access.ts). It enters this list only through
 * `connect`, which takes a `PickedFolder` — what the desktop app's main process sends after the
 * person chose a folder in the system picker. The web server's route for it answers only the app
 * (this-computer-routes.ts), never a page, an agent, the client API or a chat, so no typed path can
 * become a grant. Disconnecting, changing a mode and the switch go the same way.
 *
 * A file this version does not know (a higher `format`) is refused, never rewritten. A missing file
 * is the empty list with the switch off. Beside it, in `<home>/this-computer/`, are what the daemon
 * runs with — its work directory, its token and `roots.json`, the union of every agent's folders,
 * which the daemon re-reads when it changes (src/boxd/headless.ts `rootsFromFile`) — and
 * `seen.json`, when the daemon was last seen running.
 */

import { randomBytes, randomUUID } from "node:crypto";
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from "node:fs";
import { basename, join } from "node:path";
import type { Repository } from "./bundles.ts";
import { folderRefusal, type FolderRefusal, type LocalGrant, type LocalMode } from "./local-access.ts";

export const THIS_COMPUTER_FILE = "this-computer.json";
export const THIS_COMPUTER_FORMAT = 1;
/** The box this computer's native environment is registered as (boxes.json): a name, not shown to people; the computer's own name is. */
export const THIS_COMPUTER_BOX = "this-computer";

export interface ThisComputerState {
  enabled: boolean;
  grants: LocalGrant[];
}

/** A folder the person chose in the system folder picker, as the desktop app's main process reports it. Nothing else constructs one. */
export interface PickedFolder {
  via: "picker";
  path: string;
}

export class ThisComputerRefused extends Error {
  constructor(readonly code: FolderRefusal | "not-picked" | "unknown-agent" | "unknown-grant" | "already-connected" | "not-a-folder" | "bad-mode", detail?: string) {
    super(detail ?? code);
  }
}

function writeWhole(path: string, text: string): void {
  mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  const fd = openSync(temporary, "w", 0o600);
  try {
    writeSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(temporary, path);
}

function readGrant(raw: unknown): LocalGrant | undefined {
  const entry = raw as Partial<LocalGrant> | null;
  if (!entry || typeof entry.id !== "string" || typeof entry.agentId !== "string" || typeof entry.path !== "string" || !entry.path.startsWith("/")) return undefined;
  if (entry.mode !== "ro" && entry.mode !== "rw") return undefined;
  const changed = typeof entry.changedAt === "string" ? { changedAt: entry.changedAt } : {};
  return { id: entry.id, agentId: entry.agentId, path: entry.path, mode: entry.mode, connectedBy: String(entry.connectedBy ?? ""), connectedAt: String(entry.connectedAt ?? ""), ...changed };
}

/** The list on this computer. Every change is written before it returns, and the daemon's roots follow it. */
export class ThisComputer {
  readonly file: string;
  readonly dir: string;

  constructor(private readonly home: string, private readonly now: () => Date = () => new Date()) {
    this.file = join(home, THIS_COMPUTER_FILE);
    this.dir = join(home, "this-computer");
  }

  read(): ThisComputerState {
    let parsed: { format?: unknown; enabled?: unknown; grants?: unknown };
    try {
      parsed = JSON.parse(readFileSync(this.file, "utf8")) as typeof parsed;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { enabled: false, grants: [] };
      throw new Error(`${this.file} cannot be read (${error instanceof Error ? error.message : String(error)}). Not rewriting it: it is the list of folders agents may reach.`);
    }
    if (typeof parsed.format !== "number" || parsed.format > THIS_COMPUTER_FORMAT) throw new Error(`${this.file} is format ${String(parsed.format)}, which this version does not know. Not rewriting it.`);
    const grants = Array.isArray(parsed.grants) ? parsed.grants.map(readGrant).filter((grant): grant is LocalGrant => grant !== undefined) : [];
    return { enabled: parsed.enabled === true, grants };
  }

  private write(state: ThisComputerState): ThisComputerState {
    writeWhole(this.file, `${JSON.stringify({ format: THIS_COMPUTER_FORMAT, enabled: state.enabled, grants: state.grants }, null, 2)}\n`);
    this.writeRoots(state);
    return state;
  }

  /** Where the daemon works, keeps its token, and reads its roots. */
  get daemonPaths(): { workDir: string; tokenFile: string; rootsFile: string } {
    return { workDir: join(this.dir, "work"), tokenFile: join(this.dir, "daemon.token"), rootsFile: join(this.dir, "roots.json") };
  }

  /** The daemon's roots: its work directory, and every connected folder once (rw when any agent may change it). Off, only the work directory. */
  roots(state: ThisComputerState = this.read()): Repository[] {
    const byPath = new Map<string, LocalMode>();
    if (state.enabled) for (const grant of state.grants) byPath.set(grant.path, byPath.get(grant.path) === "rw" ? "rw" : grant.mode);
    return [{ path: this.daemonPaths.workDir, mode: "rw" }, ...[...byPath].map(([path, mode]) => ({ path, mode }))];
  }

  writeRoots(state: ThisComputerState = this.read()): string {
    const { rootsFile, workDir } = this.daemonPaths;
    mkdirSync(workDir, { recursive: true, mode: 0o700 });
    writeWhole(rootsFile, `${JSON.stringify(this.roots(state))}\n`);
    return rootsFile;
  }

  /** The daemon's token, made once (mode 0600). */
  daemonToken(): string {
    const { tokenFile } = this.daemonPaths;
    if (!existsSync(tokenFile)) writeWhole(tokenFile, `${randomBytes(24).toString("hex")}\n`);
    return readFileSync(tokenFile, "utf8").trim();
  }

  setEnabled(enabled: boolean): ThisComputerState {
    return this.write({ ...this.read(), enabled });
  }

  /**
   * A folder the person picked, connected read-only for one agent. Read-only needs nothing more
   * than the picker; allowing changes is `setMode`, a separate step.
   */
  connect(picked: PickedFolder, input: { agentId: string; agentKnown: boolean; by: string; isDirectory: (path: string) => boolean }): LocalGrant {
    if (picked.via !== "picker") throw new ThisComputerRefused("not-picked");
    if (!input.agentKnown) throw new ThisComputerRefused("unknown-agent");
    const refusal = folderRefusal(picked.path, { installationHome: this.home });
    if (refusal !== undefined) throw new ThisComputerRefused(refusal);
    if (!input.isDirectory(picked.path)) throw new ThisComputerRefused("not-a-folder", picked.path);
    const state = this.read();
    if (state.grants.some(grant => grant.agentId === input.agentId && grant.path === picked.path)) throw new ThisComputerRefused("already-connected");
    const grant: LocalGrant = { id: `lg_${randomUUID()}`, agentId: input.agentId, path: picked.path, mode: "ro", connectedBy: input.by, connectedAt: this.now().toISOString() };
    this.write({ ...state, grants: [...state.grants, grant] });
    return grant;
  }

  setMode(grantId: string, mode: string): LocalGrant {
    if (mode !== "ro" && mode !== "rw") throw new ThisComputerRefused("bad-mode");
    const state = this.read();
    const found = state.grants.find(grant => grant.id === grantId);
    if (found === undefined) throw new ThisComputerRefused("unknown-grant");
    const changed: LocalGrant = { ...found, mode, changedAt: this.now().toISOString() };
    this.write({ ...state, grants: state.grants.map(grant => (grant.id === grantId ? changed : grant)) });
    return changed;
  }

  /** Ends one connection. The folder and its files stay where they are; only the agent's reach ends. */
  disconnect(grantId: string): LocalGrant {
    const state = this.read();
    const found = state.grants.find(grant => grant.id === grantId);
    if (found === undefined) throw new ThisComputerRefused("unknown-grant");
    this.write({ ...state, grants: state.grants.filter(grant => grant.id !== grantId) });
    return found;
  }

  /**
   * The old host door's one typed working directory (`hostExec.cwd`, INV-2394 decision 13) becomes one
   * folder the default agent may change, once: the person had already let agents run commands there.
   * Not when the folder could not be connected by the picker either (the home folder, a credential
   * folder, LumenBox's own data) — then the old setting keeps working as it did. Done at most once:
   * a folder the person disconnects afterwards stays disconnected.
   */
  migrateHostExec(input: { enabled?: boolean; cwd?: string }, agentId: string | undefined, isDirectory: (path: string) => boolean): LocalGrant | undefined {
    const marker = join(this.dir, "host-exec-moved.json");
    if (input.enabled !== true || input.cwd === undefined || agentId === undefined || existsSync(marker)) return undefined;
    const path = input.cwd.trim();
    if (folderRefusal(path, { installationHome: this.home }) !== undefined || !isDirectory(path)) return undefined;
    const state = this.read();
    const at = this.now().toISOString();
    const existing = state.grants.find(grant => grant.agentId === agentId && grant.path === path);
    const grant: LocalGrant = existing !== undefined ? { ...existing, mode: "rw", changedAt: at } : { id: `lg_${randomUUID()}`, agentId, path, mode: "rw", connectedBy: "hostExec (moved on upgrade)", connectedAt: at };
    this.write({ enabled: true, grants: existing !== undefined ? state.grants.map(entry => (entry.id === existing.id ? grant : entry)) : [...state.grants, grant] });
    writeWhole(marker, `${JSON.stringify({ at, path, agentId })}\n`);
    return grant;
  }

  /** When the daemon was last seen running and what the computer is called, kept across restarts so another device can say so. */
  lastSeen(): { at?: string; name?: string } {
    try {
      const seen = JSON.parse(readFileSync(join(this.dir, "seen.json"), "utf8")) as { at?: unknown; name?: unknown };
      return { ...(typeof seen.at === "string" ? { at: seen.at } : {}), ...(typeof seen.name === "string" ? { name: seen.name } : {}) };
    } catch {
      return {};
    }
  }

  markSeen(name: string | undefined, at: Date = this.now()): void {
    writeWhole(join(this.dir, "seen.json"), `${JSON.stringify({ at: at.toISOString(), ...(name !== undefined && name !== "" ? { name } : {}) })}\n`);
  }
}

/** The folder's own name, which the list shows beside its path. */
export function folderName(path: string): string {
  return basename(path) || path;
}
