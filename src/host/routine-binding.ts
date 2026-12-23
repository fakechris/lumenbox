/**
 * Which agent each routine runs as: one record per routine, kept by the host (INV-3421).
 *
 * A routine's file can be written by anyone who can reach the folder, and it may name the agent it
 * wants to run as. Who created it, who last touched the folder and who was set to run it are
 * three different facts; this ledger holds the third and nothing else decides it. A record is
 * written at the three places where somebody with the right to say so says it: an agent saving
 * its own routine, a person creating one on the page, and a person assigning a runner.
 *
 * A record with no `runner` is a decision too: the routine runs as its sandbox's default agent,
 * whoever that is on the day. No record at all means nobody has decided. The two are different
 * facts and are read differently (routine-runner.ts). `by` is who decided, with its kind written
 * down instead of read from the shape of an id.
 */

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { appendLineDurably, type LedgerKind } from "./jsonl.ts";

export const LEDGER_KIND: LedgerKind = "record";

export type BindingActor = { kind: "agent" | "person" | "host"; id: string };
/** `agent-write`: an agent saved the file. `page`: a person made it on the page. `assigned`: a person set the runner. `upgrade`: taken once from what ran before this ledger existed. */
export type BindingHow = "agent-write" | "page" | "assigned" | "upgrade";

export interface RunnerBinding {
  box: string;
  slug: string;
  runner?: string;
  by: BindingActor;
  how: BindingHow;
  at: string;
}

type Row = RunnerBinding | { box: string; upgraded: string } | { box: string; slug: string; forgotten: string };

const keyOf = (box: string, slug: string) => JSON.stringify([box, slug]);

/** The record's file, under the installation's home. */
export const ROUTINE_RUNNERS_FILE = "routine-runners.jsonl";

export class RoutineRunners {
  private readonly rows = new Map<string, RunnerBinding>();
  private readonly upgradedBoxes = new Set<string>();

  /** `path` null keeps no file, for tests. */
  constructor(private readonly path: string | null, private readonly now: () => Date = () => new Date()) {
    if (path === null || !existsSync(path)) return;
    for (const line of readFileSync(path, "utf8").split("\n")) {
      if (line.trim() === "") continue;
      let row: Partial<RunnerBinding> & { upgraded?: string; forgotten?: string };
      // A torn line costs that record, not the file.
      try { row = JSON.parse(line) as typeof row; } catch { continue; }
      if (typeof row.box !== "string") continue;
      if (typeof row.upgraded === "string") { this.upgradedBoxes.add(row.box); continue; }
      if (typeof row.slug === "string" && typeof row.forgotten === "string") { this.rows.delete(keyOf(row.box, row.slug)); continue; }
      const by = row.by;
      if (typeof row.slug !== "string" || by === undefined || typeof by.id !== "string" || (by.kind !== "agent" && by.kind !== "person" && by.kind !== "host")) continue;
      this.rows.set(keyOf(row.box, row.slug), {
        box: row.box, slug: row.slug, ...(typeof row.runner === "string" && row.runner !== "" ? { runner: row.runner } : {}),
        by: { kind: by.kind, id: by.id }, how: row.how ?? "assigned", at: row.at ?? "",
      });
    }
  }

  get(box: string, slug: string): RunnerBinding | undefined {
    return this.rows.get(keyOf(box, slug));
  }

  /** Records who runs this routine from now on. `runner` undefined: the sandbox's default agent. */
  set(box: string, slug: string, runner: string | undefined, by: BindingActor, how: BindingHow): RunnerBinding {
    const row: RunnerBinding = { box, slug, ...(runner !== undefined ? { runner } : {}), by, how, at: this.now().toISOString() };
    this.append(row);
    this.rows.set(keyOf(box, slug), row);
    return row;
  }

  /** The routine this record was about is gone and another was made at its name: nobody has decided for the new one. */
  forget(box: string, slug: string): void {
    if (!this.rows.has(keyOf(box, slug))) return;
    this.append({ box, slug, forgotten: this.now().toISOString() });
    this.rows.delete(keyOf(box, slug));
  }

  /** Whether the routines that existed before this ledger have been given their records in this sandbox. */
  upgraded(box: string): boolean {
    return this.upgradedBoxes.has(box);
  }

  markUpgraded(box: string): void {
    if (this.upgradedBoxes.has(box)) return;
    this.append({ box, upgraded: this.now().toISOString() });
    this.upgradedBoxes.add(box);
  }

  private append(row: Row): void {
    if (this.path === null) return;
    mkdirSync(dirname(this.path), { recursive: true });
    appendLineDurably(this.path, JSON.stringify(row));
  }
}

/**
 * What an agent saving a routine's file does to its record: it decides once, when the routine is made or when nobody
 * has decided yet, and never again. The file's `agent:` line is read here, at that one moment, as the maker's request.
 *
 * Naming itself (by id, or by the name it has that day) binds the routine to it. Naming nobody leaves a routine it
 * makes to the default agent. Naming someone else decides nothing, because that would be borrowing: the routine stays
 * undecided and is refused with the way out.
 *
 * After that a save changes nothing here, whoever saves and whatever the file says: an edit to the text, a script
 * beside it, a line still carrying the agent's old name after a rename. The file says what the routine does; who runs
 * it is changed by setting it (POST /api/schedules/runner), not by writing.
 */
export function agentSaved(
  runners: RoutineRunners,
  input: { box: string; slug: string; agentId: string; agentName: string; asks: string | undefined; born: boolean },
): RunnerBinding | undefined {
  const current = runners.get(input.box, input.slug);
  if (current !== undefined && !input.born) return current;
  const asked = input.asks?.trim() ?? "";
  const self = asked !== "" && (asked === input.agentId || asked.toLowerCase() === input.agentName.trim().toLowerCase());
  const by: BindingActor = { kind: "agent", id: input.agentId };
  if (self) return runners.set(input.box, input.slug, input.agentId, by, "agent-write");
  if (input.born && asked === "") return runners.set(input.box, input.slug, undefined, by, "agent-write");
  // Made anew where an older routine was, naming someone else: the earlier record was about that one, and nobody has decided for this one.
  if (input.born) runners.forget(input.box, input.slug);
  return undefined;
}
