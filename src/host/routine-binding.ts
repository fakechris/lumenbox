/**
 * Which agent each routine runs as: one record per routine, kept by the host (INV-3421).
 *
 * A routine's file can be written by anyone who can reach the folder, and it may name the agent it
 * wants to run as. Who created it, who last touched the folder and who was set to run it are
 * three different facts; this ledger holds the third and nothing else decides it. A record is
 * written at the three places where somebody with the right to say so says it: an agent saving
 * its own routine, a person creating one on the page, and a person assigning a runner.
 *
 * `runner` absent means the routine runs as its sandbox's default agent, whoever that is on the
 * day. `by` is who decided, with its kind written down instead of read from the shape of an id.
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

type Row = RunnerBinding | { box: string; upgraded: string };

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
      let row: Partial<RunnerBinding> & { upgraded?: string };
      // A torn line costs that record, not the file.
      try { row = JSON.parse(line) as typeof row; } catch { continue; }
      if (typeof row.box !== "string") continue;
      if (typeof row.upgraded === "string") { this.upgradedBoxes.add(row.box); continue; }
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
 * What an agent saving a routine's file does to its record. The file's `agent:` line is the
 * agent's request; it is honoured here, where the host knows who is asking, and never read again
 * to decide who runs.
 *
 * An agent decides for a routine it made, or one nobody has decided for. Naming itself binds the
 * routine to it; naming nobody leaves it to the default agent; naming someone else binds nothing,
 * because that would be borrowing. A routine somebody else decided for is not changed by a write.
 */
export function agentSaved(
  runners: RoutineRunners,
  input: { box: string; slug: string; agentId: string; agentName: string; asks: string | undefined; born: boolean },
): RunnerBinding | undefined {
  const current = runners.get(input.box, input.slug);
  const own = current === undefined || (current.by.kind === "agent" && current.by.id === input.agentId);
  // Made anew where an older routine was: the earlier record was about that one.
  if (!own && !input.born) return current;
  const asked = input.asks?.trim();
  const self = asked !== undefined && asked !== "" && (asked === input.agentId || asked.toLowerCase() === input.agentName.trim().toLowerCase());
  const runner = self ? input.agentId : undefined;
  if (!input.born && current !== undefined && current.runner === runner) return current;
  if (!input.born && current === undefined && runner === undefined) return undefined;
  return runners.set(input.box, input.slug, runner, { kind: "agent", id: input.agentId }, "agent-write");
}
