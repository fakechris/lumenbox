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

export class JoiningRecord {
  /** Per source and directory id, the roster people it became, in the order the ledger says so. */
  private readonly became = new Map<string, { at: string; id: string }[]>();
  private readonly called = new Map<string, { source: DirectorySource; subject: string; name: string }>();
  /** When a sign-in was last given to or taken from somebody by an Admin. */
  private readonly moved = new Map<string, string>();

  static async read(home: string): Promise<JoiningRecord> {
    const record = new JoiningRecord();
    for await (const raw of streamLines(ledgerSources(join(home, ACTIVATIONS_LEDGER)))) {
      const line = lineOf(raw), source = line && sourceOf(line), at = text(line?.at);
      if (line === undefined || source === undefined || at === undefined) continue;
      for (const person of [{ subject: text(line.subject), id: text(line.principalId), name: text(line.name) }, ...listed(line)]) {
        if (person.subject === undefined) continue;
        const key = JSON.stringify([sourceKey(source), person.subject]);
        if (person.name !== undefined) record.called.set(key, { source, subject: person.subject, name: person.name });
        if (person.id !== undefined) record.became.set(key, [...(record.became.get(key) ?? []), { at, id: person.id }]);
      }
    }
    for await (const raw of streamLines(ledgerSources(join(home, ADMINISTRATION_LEDGER)))) {
      if (!raw.includes('"people.sign-in-') && !raw.includes('"people.add"')) continue;
      const line = lineOf(raw), signIn = text(line?.subject), at = text(line?.at);
      if (signIn !== undefined && at !== undefined) record.moved.set(signIn, at);
    }
    return record;
  }

  /** The roster person a directory id stood for at that time: the one it next became, else the one it last was, else the id it would be given. */
  personOf(source: DirectorySource, subject: string, at: string): string {
    const became = this.became.get(JSON.stringify([sourceKey(source), subject])) ?? [];
    return (became.find(each => each.at >= at) ?? became.at(-1))?.id ?? `${source.channelId}:${subject}`;
  }

  /** What the record last called each person it names, by roster id: for somebody the roster no longer holds. */
  names(): Map<string, string> {
    return new Map([...this.called.values()].map(({ source, subject, name }) => [this.personOf(source, subject, "\uffff"), name]));
  }

  /** Whether an Admin gave this sign-in to somebody, or took it from them, after that time: then who holds it now says nothing about then. */
  movedSince(signIn: string, at: string): boolean { return (this.moved.get(signIn) ?? "") > at; }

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
