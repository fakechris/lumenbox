/**
 * PROTOTYPE (INV-3508) — not for merge. The requests the work attention holds.
 *
 * Reading and changing are two things, kept apart here:
 *
 * - A request taken to be **changed** (`get`, `set`) is a working copy. It is remembered as it was at the last save (so a
 *   save writes the ones that changed and looks at no others) and at the last commit (so a failed save or a rolled-back
 *   transaction puts back those and no others), and it stays in memory until its change is committed or rolled back,
 *   however much is read in between. Nothing about how memory is kept small decides whether a change takes.
 * - A request taken to be **read** (`read`) that has ended and is not a working copy is a frozen copy in a cache of fixed
 *   size. Writing to it throws. Taking it to be changed makes a working copy of it.
 *
 * What is open is always a working copy and stays; what has ended leaves once nothing is pending on it.
 */
const ended = (row: { status: string }): boolean => row.status === "answered" || row.status === "cancelled";
function frozen<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) { Object.freeze(value); for (const part of Object.values(value)) frozen(part); }
  return value;
}
export class WorkRecords<T extends { id: string; status: string }> {
  private readonly rows = new Map<string, T>();
  private readonly cache = new Map<string, T>();
  private readonly sinceSave = new Map<string, string | null>();
  private readonly sinceCommit = new Map<string, string | null>();
  private readonly fetched = new Set<string>();
  /** `cap`: how many ended requests are held only because somebody read them. */
  constructor(private readonly fetch: (id: string) => T | undefined, private readonly cap = 64) {}
  private note(id: string, row: T | undefined): void {
    if (this.sinceSave.has(id)) return;
    const was = row ? JSON.stringify(row) : null;
    this.sinceSave.set(id, was);
    if (!this.sinceCommit.has(id)) this.sinceCommit.set(id, was);
  }
  /** The request, to change: a working copy, remembered as it is now, and held until that change is committed or put back. */
  get(id: string): T | undefined {
    let row = this.rows.get(id);
    if (!row) {
      const read = this.cache.get(id);
      // Not there is not remembered: asking for what does not exist costs no memory.
      if (!(row = read ? structuredClone(read) : this.fetch(id))) return undefined;
      this.cache.delete(id); this.rows.set(id, row); this.fetched.add(id);
    }
    this.note(id, row);
    return row;
  }
  /** The request, to read. One that has ended and is nobody's working copy comes frozen, from a cache of fixed size. */
  read(id: string): T | undefined {
    const held = this.rows.get(id);
    if (held) return held;
    let row = this.cache.get(id);
    if (row) { this.cache.delete(id); this.cache.set(id, row); return row; }
    if (!(row = this.fetch(id))) return undefined;
    if (!ended(row)) { this.rows.set(id, row); return row; }        // open: it belongs with the working copies
    this.cache.set(id, frozen(row));
    for (const old of this.cache.keys()) { if (this.cache.size <= this.cap) break; this.cache.delete(old); }
    return row;
  }
  /** Held as a working copy. */
  peek(id: string): T | undefined { return this.rows.get(id); }
  set(id: string, row: T): void { this.note(id, this.rows.get(id)); this.cache.delete(id); this.rows.set(id, row); }
  /** The working copies: the open work and whatever is being changed. Read only. */
  values(): IterableIterator<T> { return this.rows.values(); }
  get size(): number { return this.rows.size; }
  get cached(): number { return this.cache.size; }
  clear(): void { this.rows.clear(); this.cache.clear(); this.sinceSave.clear(); this.sinceCommit.clear(); this.fetched.clear(); }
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
    for (const id of new Set([...this.sinceCommit.keys(), ...this.fetched])) { const row = this.rows.get(id); if (row && ended(row) && !keep(row)) { this.rows.delete(id); left.push(row); } }
    this.sinceCommit.clear(); this.sinceSave.clear(); this.fetched.clear();
    return left;
  }
  /** Not committed: every touched request is as it was at the last commit. Returns the ids put back. */
  restore(revive: (row: T) => T): string[] {
    const ids = [...this.sinceCommit.keys()];
    for (const [id, was] of this.sinceCommit) { this.cache.delete(id); if (was === null) this.rows.delete(id); else this.rows.set(id, revive(JSON.parse(was) as T)); }
    this.sinceCommit.clear(); this.sinceSave.clear();
    return ids;
  }
}
