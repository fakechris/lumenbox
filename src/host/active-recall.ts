/** One turn and one private ledger. Events contain an approved entity label,
 * never a tool response, transcript, proposed permission, or a memory write. */
import { dedupe, type MemoryRecord } from "./memory.ts";
import { versionOf } from "./memory-admin.ts";
import { recallable, scopeOf } from "./memory-scope.ts";

type Scope = Readonly<{ agent: string; box: string; person: string; conversation: string; task: string; epoch: number }>;
type Clue = Scope & { reason: "switch" | "entity" | "conflict"; entity: string };
type Source = {
  scope: Scope;
  catalog: ReadonlyMap<string, string>;
  /** Live authorization for this event, ledger and reader. Absent on stop or revocation. */
  current: () => Scope | undefined;
  ownsMessage?: (id: string) => boolean;
  now: () => number;
  load: () => readonly MemoryRecord[];
};
type Hint = { id: string; at: string; from: string[]; scope: string; text: string };
export type Mode = "shadow" | "switch" | "mid";

function same(a: Scope, b: Scope | undefined) {
  return b !== undefined && a.agent === b.agent && a.box === b.box && a.person === b.person &&
    a.conversation === b.conversation && a.task === b.task && a.epoch === b.epoch;
}

export class RecallWindow {
  private readonly scope: Scope;
  private readonly seen = new Set<string>();
  private readonly issued = new Map<string, string>();
  private stopped = false;
  readonly stats = { observed: 0, reads: 0, bytes: 0, ms: 0 };

  constructor(private readonly source: Source, private readonly mode: Mode = "shadow") {
    this.scope = { ...source.scope };
  }

  stop() {
    this.stopped = true;
    this.issued.clear();
  }

  allowed() {
    if (this.stopped) return false;
    try {
      if (same(this.scope, this.source.current())) return true;
    } catch { /* A missing decision cannot extend access. */ }
    this.stop();
    return false;
  }

  private lookup(topic: string): Hint | undefined {
    if (!this.allowed() || this.stats.reads >= 6) return;
    const start = performance.now();
    this.stats.reads++;
    try {
      const now = this.source.now();
      const ledger = this.source.load();
      if (!Number.isFinite(now) || ledger.length > 512) return;
      const visible = ledger.filter(r => Date.parse(r.at) <= now && scopeOf(r, "own") === "agent" &&
        (r.box === undefined || r.box === this.scope.box) && (r.about === undefined || r.about === this.scope.person));
      // This experiment admits only confirmed personal facts with dated references
      // to the same conversation. A later withdrawal must not restore its predecessor.
      const confirmed = visible.filter(r => r.kind === "fact" && !r.held && r.verifiedBy === this.scope.person &&
        r.verifiedAt && Date.parse(r.verifiedAt) <= now && r.review?.decision !== "rejected" &&
        (r.validFrom === undefined || Date.parse(r.validFrom) <= now) &&
        r.from?.length && r.from.every(ref => {
          if (ref.startsWith("message:")) return this.source.ownsMessage?.(ref.slice(8)) === true;
          const prefix = `${this.scope.conversation}@`;
          if (!ref.startsWith(prefix)) return false;
          const date = ref.slice(prefix.length);
          return Date.parse(date.length === 16 ? `${date}Z` : date) <= now;
        }));
      const replaced = new Set(confirmed.map(r => r.supersedes));
      const effective = new Set(recallable(confirmed).filter(r =>
        (r.validUntil === undefined || Date.parse(r.validUntil) > now) &&
        (r.reviewBy === undefined || Date.parse(r.reviewBy) > now)));
      const facts = dedupe(visible.filter(r => r.kind === "retraction" || effective.has(r)));
      const matches = facts.filter(r => !replaced.has(versionOf(r)) && r.text.startsWith(`${topic}:`));
      const record = matches[0];
      if (!this.allowed() || matches.length !== 1 || !record?.from?.length) return;
      return { id: versionOf(record), text: record.text, from: [...record.from], at: record.at, scope: scopeOf(record, "own") };
    } catch {
      return;
    } finally {
      this.stats.ms += performance.now() - start;
    }
  }

  observe(clue: Clue): Hint | undefined {
    if (!same(this.scope, clue) || !this.allowed()) return;
    const topic = this.source.catalog.get(clue.entity);
    if (!topic) return;
    this.stats.observed++;
    if (this.mode === "shadow" || (this.mode === "switch" && clue.reason !== "switch")) return;
    const key = (clue.reason === "conflict" ? "conflict:" : "entity:") + topic;
    if (this.seen.has(key) || this.seen.size >= 3) return;
    this.seen.add(key);
    const hint = this.lookup(topic);
    if (!hint || this.issued.has(hint.id)) return;
    if (!this.fits(hint)) return;
    this.issued.set(hint.id, topic);
    return hint;
  }

  private fits(hint: Hint) {
    const bytes = Buffer.byteLength(JSON.stringify(hint));
    if (bytes + this.stats.bytes > 800) return false;
    this.stats.bytes += bytes;
    return true;
  }

  verify(id: string): Hint | undefined {
    const topic = this.issued.get(id);
    if (!topic) return;
    const fresh = this.lookup(topic);
    return fresh?.id === id && this.fits(fresh) ? fresh : undefined;
  }
}
