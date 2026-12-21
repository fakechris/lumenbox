/**
 * A person's "ask me before every step" (INV-2778, INV-2820): one choice per person, kept where the
 * gate's other answers are kept.
 *
 * It was a file of its own (`permissions-prefs.json`) beside the policy record, the tier gate and the
 * task's level: a second store for "how much does an agent ask", which the gate read through a callback
 * and the settings page wrote around it. Now it is a line in the policy record (`ask-mode`), replayed
 * with the standing grants and re-stated by compaction like them, so the gate is the one place that
 * holds it and the one place anything reads it from. An earlier file is folded in once and renamed.
 *
 * Whose choice applies is the gate's caller's question (`askingPerson`): the person a turn runs for,
 * or, on an organisation, the one member of the agent's own box when nobody is (a timed run of a
 * member's agent). On a personal installation there is one person, and every call is theirs.
 */

import { existsSync, readFileSync, renameSync } from "node:fs";
import { Principals } from "./principals.ts";
import type { InstallationMode } from "./installation.ts";

export type ApprovalDefaultMode = "important_only" | "always_ask";

/** The key of the installation's one person on a personal installation, and of anyone unnamed. */
export const NOBODY_NAMED = "default";

/** One line of the policy record: a person chose how often to be asked. */
export interface AskModeEvent { at: string; kind: "ask-mode"; principal: string; mode: ApprovalDefaultMode; by: string }

export interface AskModeChoice { defaultMode: ApprovalDefaultMode; updatedAt: string }

export function askModeOf(value: unknown): ApprovalDefaultMode | undefined {
  return value === "important_only" || value === "always_ask" ? value : undefined;
}

/** Every person's choice as the record has it. */
export class AskModes {
  private readonly modes = new Map<string, AskModeChoice>();

  note(event: AskModeEvent): void {
    const mode = askModeOf(event.mode);
    if (mode !== undefined && typeof event.principal === "string") this.modes.set(event.principal, { defaultMode: mode, updatedAt: event.at });
  }

  get(key: string): AskModeChoice {
    return { ...(this.modes.get(key) ?? { defaultMode: "important_only", updatedAt: "" }) };
  }

  has(key: string): boolean { return this.modes.has(key); }

  /** What compaction writes back ahead of the tail, so a choice made long ago still holds. */
  restated(): AskModeEvent[] {
    return [...this.modes].map(([principal, { defaultMode, updatedAt }]) => ({ at: updatedAt, kind: "ask-mode", principal, mode: defaultMode, by: "compaction" }));
  }
}

/**
 * Folds a `permissions-prefs.json` an earlier version wrote into the record, once: each choice the record
 * does not already hold becomes an `ask-mode` line, and the file is renamed so it is never read again.
 * Left in place when a line could not be written, to be tried at the next start.
 */
export function foldPrefsFile(path: string, modes: AskModes, write: (event: AskModeEvent) => boolean, log: (line: string) => void): void {
  if (!existsSync(path)) return;
  let principals: Record<string, { defaultMode?: unknown; updatedAt?: unknown }> = {};
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as { principals?: unknown };
    if (raw?.principals !== null && typeof raw?.principals === "object") principals = raw.principals as typeof principals;
  } catch {
    log(`policy: ${path} could not be read; its choices were not carried over`);
  }
  for (const [principal, entry] of Object.entries(principals)) {
    const mode = askModeOf(entry?.defaultMode);
    if (mode === undefined || modes.has(principal)) continue;
    const event: AskModeEvent = { at: typeof entry.updatedAt === "string" && entry.updatedAt !== "" ? entry.updatedAt : new Date().toISOString(), kind: "ask-mode", principal, mode, by: "migration" };
    if (!write(event)) return;
    modes.note(event);
  }
  try { renameSync(path, `${path}.migrated`); } catch (error) { log(`policy: cannot rename ${path}: ${String(error)}`); }
}

interface Roster { installation(): { mode: InstallationMode }; personOf(id: string): { id: string } | undefined }

/**
 * Whose choice a call is under. A personal installation has one person, so every call is theirs, however it
 * arrived (`undefined`: the one key). On an organisation it is the person the call is for, as the roster names
 * them; for a run nobody started — a routine's window, a wake — the one member of the agent's own box, so a
 * member's choice holds over their agent's timed runs too. An agent in a shared box with nobody asking: nobody.
 */
export function askingPersonIn(membersOf: (agentId: string) => "everyone" | readonly string[], roster: () => Roster = () => new Principals()) {
  return (principalId: string | undefined, agentId: string | undefined): string | undefined => {
    const people = roster();
    if (people.installation().mode !== "organisation") return undefined;
    if (principalId !== undefined && principalId.trim() !== "") return people.personOf(principalId.trim())?.id ?? principalId.trim();
    if (agentId === undefined) return undefined;
    let members: "everyone" | readonly string[];
    try { members = membersOf(agentId); } catch { return undefined; }
    return members !== "everyone" && members.length === 1 ? members[0] : undefined;
  };
}
