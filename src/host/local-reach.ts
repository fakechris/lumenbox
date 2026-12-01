/**
 * What a turn needs to reach this computer (本机) for an agent (INV-2394): the list of connected
 * folders and the switch (this-computer.ts), whether the computer is online now, its name, the
 * native-environment daemon to call, and the sites a command there may reach.
 *
 * The web server builds one for the personal desktop installation (`serverLocalReach`); tests and
 * scenarios build one over a temporary home and a fake daemon. Absent — an organisation's server, a
 * CLI with no app — nothing on this computer is offered and nothing is reached.
 */

import type { BoxClient } from "../box/client.ts";
import type { LocalGrant } from "./local-access.ts";
import type { ThisComputerState } from "./this-computer.ts";

export interface LocalReach {
  /** The switch and every agent's folders, read now: a disconnect is seen by the next call. */
  state(): ThisComputerState;
  /** Whether the daemon is running for this computer now (the app is open and reporting). */
  online(): boolean;
  /** The system's name for this computer, when the app has said it. */
  computerName(): string | undefined;
  /** The daemon, when it is registered and connected; every call goes through `localAccess` first. */
  daemon(): BoxClient | undefined;
  /** The sites a command on this computer may reach (the egress allow list for this computer's box). */
  hosts(): readonly string[];
  /** Puts the card asking the person to connect a folder in front of them (prototype B); absent where nobody could answer it. */
  ask?(request: FolderAsk): void;
}

/** An agent asking the person to connect a folder: why, and near which path when it knows. Never a grant: only the picker makes one. */
export interface FolderAsk {
  agentId: string;
  why: string;
  near?: string;
  conversation?: string;
}

/** The folders connected for one agent, outermost first. */
export function foldersOf(state: ThisComputerState, agentId: string): LocalGrant[] {
  return state.grants.filter(grant => grant.agentId === agentId).sort((a, b) => a.path.localeCompare(b.path));
}

/** Whether the tools for this computer are offered to this agent: the switch is on and a folder is connected for it. */
export function offersLocal(reach: LocalReach | undefined, agentId: string): LocalGrant[] {
  if (reach === undefined) return [];
  const state = reach.state();
  return state.enabled ? foldersOf(state, agentId) : [];
}

/** A reach made after whoever holds it: the orchestrator is built before this computer's routes, which own the reach. */
export function lateReach(get: () => LocalReach): LocalReach {
  return {
    state: () => get().state(),
    online: () => get().online(),
    computerName: () => get().computerName(),
    daemon: () => get().daemon(),
    hosts: () => get().hosts(),
    ask: request => get().ask?.(request),
  };
}
