/**
 * The run ledger as the scheduler keeps it (INV-1665, INV-2756): `schedules.jsonl`, append-only, and which routine each
 * line is about.
 *
 * A routine is its slug in a box, and an installation may hold several boxes each with a routine of one slug. So in memory
 * every line is keyed: the slug in the installation's own box, `slug@box` in another. Everything folded from the ledger —
 * last runs, the host's pauses and failure streaks, stalls, ends, checks, the run list — is then one routine's, and a press
 * on one box's routine never lifts, runs or reads the other's. On disk a line keeps its `slug` and names `box` only for
 * another box; a line without `box` is the own box's, which is every line written before, so an installation with one box
 * reads its history, pauses and streaks exactly as it did.
 */

import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { appendLine, appendLineDurably } from "./jsonl.ts";
import { readRunLedger, type RunRecord } from "./routine-runs.ts";

/** A routine as a key names it: its slug, and its box when that is not the installation's own. */
export interface RoutinePlace { slug: string; boxId?: string }

/** The key of a routine in the scheduler's state: the one rule for it. */
export const routineKey = (slug: string, box: string | undefined): string => (box === undefined ? slug : `${slug}@${box}`);

/** The routine a key's text names (INV-2871): a slug never holds an `@`, so what follows the first one is its box. For a key the ledger has not met. */
export const routineOfKey = (key: string): RoutinePlace => {
  const at = key.indexOf("@");
  return at < 0 ? { slug: key } : { slug: key.slice(0, at), boxId: key.slice(at + 1) };
};

/** The key of a routine in a box, given the installation's own box: no box, or the own box, is the bare slug. */
export const routineKeyIn = (slug: string, box: string | undefined, home: string | undefined): string =>
  routineKey(slug, box === undefined || home === undefined || box === home ? undefined : box);

export class RunLedger {
  /** Each key's routine, so a line written under a key names its slug and box on disk. */
  private readonly places = new Map<string, RoutinePlace>();

  /** `home`: the installation's own box, whose routines keep their bare slug; none named, every routine does. `path` undefined keeps nothing on disk. */
  constructor(private readonly path: string | undefined, private readonly home: () => string | undefined, private readonly log: (line: string) => void) {}

  /** A routine's key. No box named is the own box, as everywhere a routine is listed. */
  key(routine: { slug: string; boxId?: string | undefined }): string {
    return routineKeyIn(routine.slug, routine.boxId, this.home());
  }

  /** The same, remembering the routine the key names: only for routines the host read, never for what a request asked. */
  keep(routine: { slug: string; boxId?: string | undefined }): string {
    return this.placed(routine.slug, this.boxOf(routine));
  }

  /** Another box's id, or undefined for the own box. A host that names no own box has one box, and every routine is in it. */
  private boxOf(routine: { boxId?: string | undefined }): string | undefined {
    const home = this.home();
    return routine.boxId === undefined || home === undefined || routine.boxId === home ? undefined : routine.boxId;
  }

  /** The routine a key names. */
  place(key: string): RoutinePlace {
    return this.places.get(key) ?? { slug: key };
  }

  private placed(slug: string, box: string | undefined): string {
    const key = routineKey(slug, box);
    if (!this.places.has(key)) this.places.set(key, { slug, ...(box !== undefined ? { boxId: box } : {}) });
    return key;
  }

  // Scheduling drops execution rows by design. Keep a bounded read projection of committed
  // events, never feeding those rows back into scheduling, retry or admission decisions.
  readonly evidence: RunRecord[] = [];
  availability = "retained";
  observe(row: RunRecord) {
    if (row.event === "execution" && !["attempt", "result", "fork", "job"].includes(row.activity?.kind ?? "")) return;
    if (row.event === "queued") return;
    this.evidence.push(row);
    if (this.evidence.length > 20_000) {
      this.evidence.splice(0, 10_000);
      if (this.availability === "retained") this.availability = "older records omitted";
    }
  }

  /** Every line on disk, oldest first, keyed. Throws when the file cannot be read, for the caller to say. */
  read(): RunRecord[] {
    try { return this.load(); }
    catch (error) { this.availability = "read_failed"; throw error; }
  }
  private load(): RunRecord[] {
    if (this.path === undefined) return [];
    // Failed journal appends can leave usage-only checkpoints. Join by the
    // execution identity. They never start or finish runs or increase a sum.
    const usage = new Map<string, number>();
    try {
      for (const row of readRunLedger(this.path + ".usage")) {
        if (row.activity?.kind === "usage" && row.run && row.boot) usage.set(JSON.stringify([row.boot, row.run]), row.activity.tokens);
      }
    } catch (error) { this.log(`Cannot read fallback usage checkpoints: ${String(error)}`); }
    return readRunLedger(this.path, () => { this.availability = "partial"; }).map(line => {
      const tokens = line.event === "started" ? usage.get(JSON.stringify([line.boot, line.run])) : undefined;
      return { ...line, slug: this.placed(line.slug, line.box), ...(tokens !== undefined ? { tokens } : {}) };
    });
  }

  /** Require execution records and receipts to commit before use. */
  append(key: string, event: RunRecord["event"], at: string, extra: Omit<RunRecord, "slug" | "at" | "event">): RunRecord {
    const { slug, boxId } = this.place(key);
    const durable = extra.execution || extra.recovered || extra.push || extra.pushId || extra.deferredWindow || event === "receipt" || event === "unchanged";
    if (this.path !== undefined) {
      try {
        mkdirSync(dirname(this.path), { recursive: true });
        (durable ? appendLineDurably : appendLine)(this.path, JSON.stringify({ slug, ...(boxId !== undefined ? { box: boxId } : {}), at, event, ...extra }));
      } catch (error) {
        if (event === "execution" && extra.activity?.kind === "usage") {
          appendLineDurably(this.path + ".usage", JSON.stringify({ slug, at, event, ...extra }));
          return { slug: key, at, event, ...extra };
        }
        if (durable) throw error;
        this.log(`${slug}: could not write the run history (${error instanceof Error ? error.message : String(error)})`);
      }
    }
    return { slug: key, at, event, ...extra };
  }
}
