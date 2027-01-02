/**
 * Who the joining record is about, as the audit timeline names and finds them (docs/111 §3.2).
 *
 * `activations.jsonl` names a person by the directory's own id for them, and the roster by a roster id: a request and the
 * approval of it are written before there is a roster person at all. Read by themselves the two never meet, so looking
 * somebody up found neither. The ledger says which roster person each directory id became (`enrolled`, `admitted`, `left`),
 * and what they were called, also for somebody turned down or removed since, whom the roster no longer names.
 *
 * Nothing is written and no line is changed: this is how a line is read.
 */
import { join } from "node:path";
import { ADMINISTRATION_LEDGER } from "./admin-ledger.ts";
import { sourceKey } from "./activations.ts";
import { ledgerSources, streamLines } from "./audit-package.ts";
import type { DirectorySource } from "./directory.ts";

export const ACTIVATIONS_LEDGER = "activations.jsonl";

type Line = Record<string, unknown>;
const text = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);
const lineOf = (raw: string): Line | undefined => { try { return JSON.parse(raw) as Line; } catch { return undefined; } };

/** A person a line of the joining record covers. */
export interface Covered { id: string; name?: string }

const sourceOf = (line: Line): DirectorySource | undefined => {
  const source = line.source as Partial<DirectorySource> | undefined;
  return source !== undefined && text(source.channelId) !== undefined ? source as DirectorySource : undefined;
};
/** The people a line lists: by directory id, by roster id, or both, as each kind of line has them. */
const listed = (line: Line): { subject?: string; id?: string; name?: string }[] => {
  const people = Array.isArray(line.people) ? line.people : Array.isArray(line.subjects) ? (line.subjects as unknown[]).map(subject => ({ subject })) : [];
  return (people as unknown[]).map(entry => typeof entry === "string" ? { id: entry }
    : { subject: text((entry as Line).subject), id: text((entry as Line).principalId), name: text((entry as Line).name) });
};

const keyOf = (source: DirectorySource, subject: string) => JSON.stringify([sourceKey(source), subject]);
/** The latest time kept for each key. */
const latest = (times: Map<string, string>, key: string, at: string) => { if (at > (times.get(key) ?? "")) times.set(key, at); };

export class JoiningRecord {
  /** Per source and directory id, the roster people it became, in the order the ledger says so. */
  private readonly became = new Map<string, { at: string; id: string }[]>();
  /** When a roster person stopped being who a directory id stands for: they left it, were removed, or lost that sign-in. */
  private readonly ended = new Map<string, string[]>();
  /** Every name the ledger gives somebody, with when: a directory id can stand for another roster person later. */
  private readonly called: { source: DirectorySource; subject: string; id?: string; name: string; at: string }[] = [];
  /** When a sign-in was last given to or taken from somebody by an Admin, and when an Admin last added each person. */
  private readonly moved = new Map<string, string>();
  private readonly added = new Map<string, string>();

  static async read(home: string): Promise<JoiningRecord> {
    const record = new JoiningRecord();
    for await (const raw of streamLines(ledgerSources(join(home, ACTIVATIONS_LEDGER)))) {
      const line = lineOf(raw), source = line && sourceOf(line), at = text(line?.at);
      if (line === undefined || source === undefined || at === undefined) continue;
      for (const { subject, id, name } of [{ subject: text(line.subject), id: text(line.principalId), name: text(line.name) }, ...listed(line)]) {
        if (subject === undefined) continue;
        const key = keyOf(source, subject);
        if (name !== undefined) record.called.push({ source, subject, name, at, ...(id !== undefined ? { id } : {}) });
        if (id !== undefined) record.became.set(key, [...(record.became.get(key) ?? []), { at, id }]);
        if (id !== undefined && line.type === "left") record.end([id], at);
      }
    }
    for await (const raw of streamLines(ledgerSources(join(home, ADMINISTRATION_LEDGER)))) {
      if (!/"people\.(sign-in-|add"|remove")/.test(raw)) continue;
      const line = lineOf(raw), at = text(line?.at), signIn = text(line?.subject), person = text(line?.person);
      if (line === undefined || at === undefined) continue;
      if (signIn !== undefined) latest(record.moved, signIn, at);
      if (person === undefined) continue;
      if (line.act === "people.add") latest(record.added, person, at);
      if (line.act === "people.remove") record.end([person], at);
      if (line.act === "people.sign-in-revoke" && signIn !== undefined) record.end([person, signIn], at);
    }
    return record;
  }

  private end(who: string[], at: string): void { const key = JSON.stringify(who); this.ended.set(key, [...(this.ended.get(key) ?? []), at]); }

  /**
   * The roster person a directory id stood for at that time: the one it had become and still was, else the one it became
   * next (a request and its approval come before there is anybody), else the one it last was, else the id it would be given.
   */
  personOf(source: DirectorySource, subject: string, at: string): string {
    const became = this.became.get(keyOf(source, subject)) ?? [], signIn = `${source.channelId}:${subject}`;
    const was = became.findLast(each => each.at <= at);
    const over = was !== undefined && [[was.id], [was.id, signIn]].some(who => this.ended.get(JSON.stringify(who))?.some(end => end >= was.at && end <= at));
    return (was !== undefined && !over ? was : became.find(each => each.at > at) ?? became.at(-1))?.id ?? signIn;
  }

  /** What the record last called each person it names, by roster id: for somebody the roster no longer holds. */
  names(): Map<string, string> {
    return new Map(this.called.map(({ source, subject, id, name, at }) => [id ?? this.personOf(source, subject, at), name]));
  }

  /**
   * Whether the person holding this sign-in now can have been its holder at that time. Not if an Admin gave it to somebody or
   * took it away since, and not if an Admin added this person since: who held it before them the record does not say.
   */
  heldSince(signIn: string, person: string, at: string): boolean { return (this.moved.get(signIn) ?? "") <= at && (this.added.get(person) ?? "") <= at; }

  /** The people a line covers beside the one it is about, by roster id. */
  covered(line: Line): Covered[] {
    const source = sourceOf(line), at = text(line.at) ?? "";
    return listed(line).flatMap(({ subject, id, name }) => {
      const person = id ?? (source !== undefined && subject !== undefined ? this.personOf(source, subject, at) : undefined);
      return person === undefined ? [] : [{ id: person, ...(name !== undefined ? { name } : {}) }];
    });
  }

  /** The one person a line is about, by roster id. */
  about(line: Line): string | undefined {
    const source = sourceOf(line), subject = text(line.subject);
    return text(line.principalId) ?? (source !== undefined && subject !== undefined ? this.personOf(source, subject, text(line.at) ?? "") : subject);
  }
}
