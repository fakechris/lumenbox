/**
 * PROTOTYPE (INV-3508) — not for merge. The requests the work attention holds, found by id, with what each was before it was
 * touched: at the last save (so a save writes the ones that changed and looks at no others) and at the last commit (so a
 * failed save or a rolled-back transaction puts back those and no others). A request that is not held is asked of the
 * store by its id, and one that has ended is let go again once nothing is pending on it: what stays in memory is the work
 * that is open, not every request there ever was.
 */
export class WorkRecords<T extends { id: string; status: string }> {
  private readonly rows = new Map<string, T>();
  private readonly sinceSave = new Map<string, string | null>();
  private readonly sinceCommit = new Map<string, string | null>();
  private readonly fetched = new Set<string>();
  /** `cap`: how many ended requests may be held only because somebody read them. `left` is told of each that goes. */
  constructor(private readonly fetch: (id: string) => T | undefined, private readonly cap = 64, private readonly left: (row: T) => void = () => {}) {}
  private note(id: string, row: T | undefined): void {
    if (this.sinceSave.has(id)) return;
    const was = row ? JSON.stringify(row) : null;
    this.sinceSave.set(id, was);
    if (!this.sinceCommit.has(id)) this.sinceCommit.set(id, was);
  }
  /** The request, to read or to change: what it is now is remembered first. */
  get(id: string): T | undefined {
    let row = this.rows.get(id);
    if (!row) {
      // Not there is not remembered: asking for what does not exist costs no memory.
      if (!(row = this.fetch(id))) return undefined;
      this.rows.set(id, row); this.fetched.add(id);
      if (this.fetched.size > this.cap) this.trim(id);
    }
    this.note(id, row);
    return row;
  }
  /** Over the cap: the ended requests read longest ago leave, each only if it is exactly as it was read. One that was
   *  changed stays until its save. */
  private trim(keep: string): void {
    for (const id of this.fetched) {
      if (this.fetched.size <= this.cap) break;
      if (id === keep) continue;
      const row = this.rows.get(id), was = this.sinceCommit.get(id);
      if (row && (row.status !== "answered" && row.status !== "cancelled" || was === undefined || was === null || JSON.stringify(row) !== was)) continue;
      this.fetched.delete(id); this.sinceSave.delete(id); this.sinceCommit.delete(id);
      if (row) { this.rows.delete(id); this.left(row); }
    }
  }
  /** Held in memory, for a reader that changes nothing. */
  peek(id: string): T | undefined { return this.rows.get(id); }
  set(id: string, row: T): void { this.note(id, this.rows.get(id)); this.rows.set(id, row); }
  /** What is held: the open work and whatever was asked for by id since the last commit. Read only. */
  values(): IterableIterator<T> { return this.rows.values(); }
  get size(): number { return this.rows.size; }
  clear(): void { this.rows.clear(); this.sinceSave.clear(); this.sinceCommit.clear(); this.fetched.clear(); }
  /** The requests that differ from what they were at the last save, and `also`. Looks only at what was touched. */
  changed(also: readonly string[] = []): T[] {
    const out = new Map<string, T>();
    for (const [id, was] of this.sinceSave) { const row = this.rows.get(id); if (row && JSON.stringify(row) !== was) out.set(id, row); }
    for (const id of also) { const row = this.rows.get(id); if (row) out.set(id, row); }
    this.sinceSave.clear();
    return [...out.values()];
  }
  /** The requests touched since the last commit, as they are now. */
  touched(): T[] { return [...this.sinceCommit.keys()].map(id => this.rows.get(id)).filter(row => row !== undefined); }
  /** Committed: nothing to put back any more, and a request that has ended leaves memory unless `keep` says so. Looks at
   *  what was touched since the last commit and at nothing else. Returns what left. */
  committed(keep: (row: T) => boolean): T[] {
    const left: T[] = [];
    for (const id of new Set([...this.sinceCommit.keys(), ...this.fetched])) { const row = this.rows.get(id); if (row && (row.status === "answered" || row.status === "cancelled") && !keep(row)) { this.rows.delete(id); left.push(row); } }
    this.sinceCommit.clear(); this.sinceSave.clear(); this.fetched.clear();
    return left;
  }
  /** Not committed: every touched request is as it was at the last commit. Returns the ids put back. */
  restore(revive: (row: T) => T): string[] {
    const ids = [...this.sinceCommit.keys()];
    for (const [id, was] of this.sinceCommit) { if (was === null) this.rows.delete(id); else this.rows.set(id, revive(JSON.parse(was) as T)); }
    this.sinceCommit.clear(); this.sinceSave.clear();
    return ids;
  }
}
