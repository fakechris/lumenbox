/**
 * Which incarnation of a box a slow callback belongs to (INV-1476).
 *
 * A box is a new incarnation when it was updated, recreated, restarted, or newly attached — a
 * personal box included — and nothing it had is guaranteed to still be there. The host
 * dialling the same boxd again is not one (INV-2838). Work that started against the old
 * incarnation can still come back: a job watch that wakes an agent
 * with "your command ended", a routine run whose result is about to be delivered. Each of
 * those takes a stamp of the box's generation when it starts and asks here before it acts;
 * a stamp from an earlier generation is dropped with one log line, `stale-generation`, and
 * nothing else happens. The counter lives in the process: a restart is a new generation for
 * every box, which is the right answer, since every callback died with the process.
 */

export interface GenerationStamp {
  boxId: string;
  generation: number;
}

export class BoxGenerations {
  private readonly current_ = new Map<string, number>();
  /** The boot id each box last answered with; no entry for a box that has never named one. */
  private readonly bootIds = new Map<string, string>();
  private readonly lastStale = new Map<string, { at: string; what: string }>();

  constructor(private readonly log: (line: string) => void = () => {}) {}

  /** The box's current generation; a box never bumped is at 0. */
  current(boxId: string): number {
    return this.current_.get(boxId) ?? 0;
  }

  /** A new incarnation: everything stamped before this is stale. `observe` decides when a connection is one. */
  bump(boxId: string, why: string): number {
    const next = this.current(boxId) + 1;
    this.current_.set(boxId, next);
    this.log(`box ${boxId}: generation ${next} (${why})`);
    return next;
  }

  /**
   * What the host just learned about a box's connection (INV-2838). The generation is the
   * boxd process that answers, so it moves only when a different one does:
   *
   *   - connected, with the boot id boxd made when it started: a new generation when that id is
   *     not the one last seen for this box, and nothing when it is — the host dialled the same
   *     boxd again, and what was running there still is;
   *   - `lost`: it stopped answering. Whether the same boxd comes back is known at the next
   *     connect, which is where a box that names itself is judged;
   *   - `removed`: revoked or detached. Cut off on purpose, so a new generation whatever it was.
   *
   * A boxd from an older image names no boot id. Nothing can tell two of its connections
   * apart, so each connect and each loss is a new generation, as all of them were before.
   */
  observe(boxId: string, what: { bootId?: string } | "lost" | "removed"): number {
    const known = this.bootIds.get(boxId);
    if (what === "removed") {
      this.bootIds.delete(boxId);
      return this.bump(boxId, "removed");
    }
    if (what === "lost") return known === undefined ? this.bump(boxId, "stopped answering") : this.current(boxId);
    if (what.bootId === undefined) {
      this.bootIds.delete(boxId);
      return this.bump(boxId, "connected");
    }
    if (what.bootId === known) return this.current(boxId);
    this.bootIds.set(boxId, what.bootId);
    return this.bump(boxId, known === undefined ? "connected" : "connected to a boxd started since");
  }

  stamp(boxId: string): GenerationStamp {
    return { boxId, generation: this.current(boxId) };
  }

  /** True, and logged, when the stamp is from an earlier generation; the caller then does nothing. */
  stale(stamp: GenerationStamp, what: string): boolean {
    if (stamp.generation === this.current(stamp.boxId)) return false;
    this.lastStale.set(stamp.boxId, { at: new Date().toISOString(), what });
    this.log(`stale-generation: ${what} was for box ${stamp.boxId} generation ${stamp.generation}, now ${this.current(stamp.boxId)}; dropped`);
    return true;
  }

  /** For the box status: the generation and the last thing dropped as stale, if any. */
  statusOf(boxId: string): { generation: number; lastStaleDrop?: { at: string; what: string } } {
    const dropped = this.lastStale.get(boxId);
    return { generation: this.current(boxId), ...(dropped !== undefined ? { lastStaleDrop: dropped } : {}) };
  }
}
