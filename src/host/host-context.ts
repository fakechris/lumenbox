/**
 * The host's context stays where it was sent, and a later turn adds only what changed.
 *
 * Where the volatile tier rides (INV-767). In the system prompt it stands before the conversation, so
 * a change to it is a change to everything behind it, whether the endpoint caches by itself or where it
 * is told to (cache-marks.ts). An automatic prefix cache is stricter still: MiniMax's matches at message
 * boundaries and treats tools, system and the first message as one unit, so one changed byte of
 * system (the memory selected for this request, a todo ticked) misses everything. Measured
 * 2026-09-26: 33 of 41 first rounds read exactly 128 tokens. There the tier goes at the end of the
 * newest message, and the system prompt and the tools are the same bytes turn after turn.
 *
 * It used to be put there for one request and left out of the history afterwards, so the next turn
 * changed a message the provider had already cached and everything from there on was read again:
 * about one whole turn, at the start of every turn. What was sent is now kept beside the transcript
 * and sent again in the same place, byte for byte, and the newest message carries what differs.
 *
 * Kept beside the transcript and not in it. The transcript is what was said, and it is read by the
 * page, the search and the exports; this holds memory and the roster. Losing the file costs one
 * uncached turn and nothing else.
 *
 * What a later turn may not be shown is not sent again:
 *   - each audience has a chain of its own: the person the turn is for, the lane, the context mode
 *     and whether it is an audit. Another person's turn never carries this one's;
 *   - a chain that showed a memory or an organisation item this turn may not be shown ends, and the
 *     next turn starts over;
 *   - Forget removes every kept file, and a turn that had read memory before it keeps nothing.
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { redactEntry } from "./admitted-text.ts";
import { activeWindow, CHARS_PER_TOKEN, type HistoryEntry } from "./compaction.ts";
import { appendLine } from "./jsonl.ts";
import { memoryProjectionManifest, type MemoryRecall } from "./memory.ts";
import { forgotten } from "./recap.ts";

/** One named piece of the volatile tier. */
export interface ContextSection {
  brief?: () => string;
  name: string;
  text: string;
}

/** What one turn's newest message carried after the words that opened it. */
interface Sent {
  audience: string;
  turnId: string;
  at: string;
  /** Carries the whole tier; the records after it carry changes to it. */
  base: boolean;
  /** The exact predecessor this change requires, absent for legacy records. */
  previous?: string;
  /** Every section as it stood after this message: its name, a digest of its text, its headings. */
  state: [name: string, digest: string, headings: string[]][];
  /** The memories it showed (memory.ts `memoryProjectionManifest`). */
  memory: string[];
  after: string;
}

export interface HostContextInput {
  /** The transcript this turn's history is read from. */
  transcript: string;
  audience: readonly unknown[];
  /** Callback tails are temporary. A human may reuse only the current uninterrupted audience chain. */
  replay?: "same-audience" | "current-only";
  /** Every memory and organisation item this turn may be shown, the recalls it is shown, and the text of the sections that quote others. */
  kept: MemoryRecall["records"];
  shown: readonly MemoryRecall[];
  quoting?: string;
  /** `forgotten.times` before any of it was read (recap.ts). */
  forgets?: number;
  /** How many entries of the window the request can carry. */
  limit: number;
  /** Where this model's history is compacted: what the changes may add up to is a share of it. */
  triggerTokens: number;
  /** Opt-in allowance for replaceable section bodies only. Never trims the initial snapshot,
   * withdrawals, mandatory instructions or the framing around a change. */
  deltaBudget?: { bytes: number; deferrable: readonly string[]; descriptionsOnly?: boolean; active?: () => boolean };
}

type Entry = { role?: string; kind?: string; text?: string; at?: string; turnId?: string; blocks?: { type?: string; name?: string }[] };

const SUFFIX = ".host-context";
/** Audiences whose chains are kept in one conversation; the oldest go first. */
const KEPT_AUDIENCES = 6;
/** Changes add up; past this share of the compaction trigger the whole tier is sent afresh and they go. */
const CHANGES_SHARE = 0.3;
/** Past this share the whole tier goes too, as it did before any of it was kept: a summary cannot make room by itself, since what is beside recent messages is not summarised. */
const CHAIN_SHARE = 0.5;
/** Repeated beside every request even when unchanged: what the agent is doing, and the recap that is always last (prompt.ts). */
const ALWAYS: ReadonlySet<string> = new Set(["plan", "goal", "critical"]);
// Memory, authority, instructions and any new categories are indivisible even in experiments.
const DEFERRABLE = new Set(["tasks", "team", "heard", "person", "chat-files"]);
/** Said again after the agent itself wrote there: its own call is newer in the conversation than the section, also when somebody has since put it back. */
const WRITTEN_BY: Readonly<Record<string, readonly string[]>> = {
  Tasks: ["tasks"], TaskProgress: ["tasks"], RememberFact: ["memory", "shared-memory"], Forget: ["memory", "shared-memory"],
};

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("base64url").slice(0, 22);
/** What a section is called in the text: its headings, or its first words where it has none. */
const headingsOf = ({ text }: ContextSection): string[] => {
  const found = [...text.matchAll(/^#+ (.+)$/gm)].map(match => match[1]!.trim());
  return found.length > 0 ? found : [text.trim().split("\n")[0]!.slice(0, 60)];
};
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const keyOf = (entry: { at?: string; turnId?: string }) => `${entry.turnId}|${entry.at}`;

/** By entry, never on it: nothing that copies, stores or exports an entry takes this along. */
const kept = new WeakMap<object, string>();

/** What followed this entry's words in the request that carried it. Empty for every entry this turn did not place. */
export function contextAfter(entry: object): string {
  return kept.get(entry) ?? "";
}

/** How a whole tier opens. */
export const WHOLE = "Assembled by the host for this turn: the tasks, plan, memory and roster that would otherwise be system text.";

/** The whole tier, as the newest message carries it. */
export function wholeContext(volatile: string, canKeep = false): string {
  return (
    `<host_context>\n${WHOLE} Not the person's words — the request is the message above.\n\n${volatile}\n</host_context>`
  );
}

function changedContext(changed: readonly ContextSection[], gone: readonly string[]): string {
  return (
    "<host_context>\nAssembled by the host for this turn. Not the person's words — the request is the message above. " +
    "The host context earlier in this conversation still holds, except where this one differs: a section here " +
    `replaces the earlier one under the same heading.${gone.length > 0 ? ` No longer in force: ${gone.map(one => `"${one}"`).join(", ")}.` : ""}\n\n` +
    `${changed.map(section => section.text).join("\n\n---\n\n")}\n</host_context>`
  );
}

/** Never a reason to lose a turn: what cannot be read, or is not in this shape, is not there. */
// A fast path for an unchanged append-only ledger. Unknown metadata always means reread.
function fileVersion(path: string): string | undefined {
  try {
    const file = statSync(path, { bigint: true });
    return [file.dev, file.ino, file.size, file.mtimeNs, file.ctimeNs].join("/");
  } catch { return undefined; }
}

function read(path: string): Sent[] {
  let text: string;
  try { text = readFileSync(path, "utf8"); } catch { return []; }
  return text.split("\n").flatMap(line => {
    try {
      const one = JSON.parse(line) as Sent;
      const shaped = typeof one.after === "string" && Array.isArray(one.memory) && one.state.every(section => section.length === 3 && Array.isArray(section[2]));
      return shaped ? [one] : [];
    } catch {
      return []; // a torn or empty line: the chain is shorter, or starts over
    }
  });
}

/** One turn's view of what earlier turns of the same audience were sent. */
export class HostContext {
  private sizes?: { base: boolean; sections: Record<string, number>; delayed: number; restored: number };
  private readonly path: string;
  private readonly audience: string;
  private readonly allowed: ReadonlySet<string>;
  private readonly input: HostContextInput;
  private state: Sent["state"] | undefined;
  private pending: { record: Pick<Sent, "base" | "state">; rendered: string } | undefined;
  /** The turn may place history again after awaiting compaction. Its right to
   * publish is still based on the file it first saw, never on a newer writer. */
  private initial?: { revision?: string; file?: string };
  /** Sections the agent wrote to after the last of them was sent. */
  private written: ReadonlySet<string> = new Set();

  constructor(input: HostContextInput) {
    this.input = input;
    this.path = input.transcript + SUFFIX;
    this.audience = digest(input.audience);
    this.allowed = new Set(memoryProjectionManifest({ records: input.kept, omitted: 0 }).body);
  }

  /**
   * The history with each earlier message carrying what it was sent with. All of the chain or none:
   * a change without the tier it changes says nothing, so once a summary has replaced the base the
   * next message carries the whole tier.
   */
  place<T>(history: readonly T[]): T[] {
    this.pending = undefined; this.sizes = undefined;
    const records = this.chain();
    const chain = new Map(records.map(one => [keyOf(one), one]));
    const window = activeWindow(history as unknown as HistoryEntry[]).slice(-this.input.limit) as Entry[];
    const carries = (entry: Entry) => entry.role === "user" && entry.kind === undefined && (entry.text ?? "").trim() !== "" && chain.has(keyOf(entry));
    const seen = window.filter(carries).map(entry => chain.get(keyOf(entry))!);
    this.written = new Set(window.slice(window.findLastIndex(carries) + 1)
      .flatMap(entry => entry.kind === "blocks" ? entry.blocks ?? [] : [])
      .flatMap(block => block.type === "tool_use" ? WRITTEN_BY[block.name ?? ""] ?? [] : []));
    const whole = seen.length > 0 && seen.length === records.length && seen.every((r, i) => r === records[i]);
    // A crash or failed ledger write can leave the previous revision readable.
    // Never defer again across an opening whose delivery cannot be established.
    const gap = this.input.deltaBudget?.descriptionsOnly && window.slice(window.findLastIndex(carries) + 1)
      .some(entry => entry.role === "user" && entry.kind === undefined && entry.text?.trim());
    this.state = whole && !gap ? seen.at(-1)!.state : undefined;
    return history.map(entry => {
      const one = chain.get(keyOf(entry as Entry));
      if (one === undefined || (entry as Entry).kind !== undefined || (entry as Entry).role !== "user") return entry;
      const copy = { ...entry };
      if (whole) kept.set(copy as object, one.after);
      return copy;
    });
  }

  /** The newest whole tier this audience was sent and the changes after it, while all of it may still be shown. */
  private chain(): Sent[] {
    const file = this.initial ? undefined : fileVersion(this.path);
    const records = read(this.path);
    const mine = records.filter(one => one.audience === this.audience);
    this.initial ??= { file, revision: mine.length ? digest(mine.at(-1)) : undefined };
    // Re-inserting an old lane's context would invalidate the transcript all
    // the way back to its first turn. Start with fresh facts at the new tail.
    if (this.input.replay === "current-only" ||
        (this.input.replay === "same-audience" && records.at(-1)?.audience !== this.audience)) return [];
    const chain = mine.slice(Math.max(0, mine.findLastIndex(one => one.base)));
    if (chain[0]?.base !== true || !chain.every(one => one.memory.every(id => this.allowed.has(id)))) return [];
    if (chain.some((r, i) => i > 0 && r.previous !== undefined && r.previous !== digest(chain[i - 1]))) return [];
    const room = this.input.triggerTokens * CHARS_PER_TOKEN, size = (some: Sent[]) => some.reduce((sum, one) => sum + one.after.length, 0);
    return size(chain) > room * CHAIN_SHARE || size(chain.slice(1)) > room * CHANGES_SHARE ? [] : chain;
  }

  /** What the newest message carries: the whole tier, or what differs from what the history already holds. */
  tail(all: readonly ContextSection[], volatile: string, canKeep = false): string {
    const sections = all.filter(section => section.text.trim() !== "");
    let state: Sent["state"] = sections.map(section => [section.name, digest(section.text), headingsOf(section)]);
    const budget = this.input.deltaBudget;
    let delayed = 0, restored = 0;
    const prepare = (rendered: string, shown = sections) => {
      if (budget?.descriptionsOnly) this.sizes = { base: !this.state, delayed, restored,
        sections: Object.fromEntries(shown.map(s => [s.name, Buffer.byteLength(s.text)])) };
      this.pending = { record: { base: this.state === undefined, state }, rendered };
      return rendered;
    };
    if (this.state === undefined) return prepare(wholeContext(volatile));
    const before = new Map(this.state.map(([name, was]) => [name, was]));
    if (budget?.descriptionsOnly) {
      const index = sections.findIndex(s => s.name === "team");
      const team = sections[index], old = before.get("team");
      if (team && old?.startsWith("brief:")) restored = Buffer.byteLength(team.text);
      else if (canKeep && team?.brief && old && old !== state[index]![1] && Buffer.byteLength(team.text) > budget.bytes &&
          (budget.active?.() ?? true)) {
        const brief = team.brief();
        if (brief.length < team.text.length) {
          delayed = Buffer.byteLength(team.text) - Buffer.byteLength(brief);
          const reduced = { name: "team", text: brief };
          sections[index] = reduced;
          state[index] = ["team", "brief:" + digest(reduced.text), headingsOf(reduced)];
        }
      }
    } else if (budget) {
      let remaining = Number.isSafeInteger(budget.bytes) ? Math.max(0, budget.bytes) : 0;
      // A deferred replacement must retire its previous value now. Absence from the
      // resulting state also makes its latest authorized value new on the next turn.
      const headings = new Map<string, Set<string>>();
      for (const [name, , titles] of [...this.state, ...state]) {
        for (const title of titles) {
          if (!headings.has(title)) headings.set(title, new Set());
          headings.get(title)!.add(name);
        }
      }
      state = state.filter(([name, hash, titles], index) => {
        if (!DEFERRABLE.has(name) || !budget.deferrable.includes(name) || this.written.has(name) ||
            before.get(name) === hash || titles.some(title => headings.get(title)!.size > 1)) return true;
        const bytes = Buffer.byteLength(sections[index]!.text);
        if (bytes > remaining) return false;
        remaining -= bytes;
        return true;
      });
    }
    const now = new Map(state.map(([name, is, headings]) => [name, { is, headings }]));
    // A heading that went is named, also where the rest of its section stands: silence would leave it in force.
    const dropped = this.state.flatMap(([name, , headings]) => headings.filter(one => !now.get(name)?.headings.includes(one)));
    // Where another section has the same heading, naming it would put that one out of force too: that one is said again, which replaces both.
    const shares = (name: string) => now.get(name)!.headings.some(one => dropped.includes(one));
    const changed = sections.filter(({ name }) => now.has(name) && (ALWAYS.has(name) || this.written.has(name) || before.get(name) !== now.get(name)!.is || shares(name)));
    const gone = dropped.filter(one => !state.some(([, , headings]) => headings.includes(one)));
    return prepare(changedContext(changed, gone), changed);
  }

  delivered(after: string) {
    if (this.pending && after.includes(this.pending.rendered)) return this.sizes;
    return;
  }

  /** Records what the message that opened this turn was sent with, before it is sent. */
  keep(opened: { turnId: string; at: string }, after: string): void {
    const pending = this.pending;
    this.pending = undefined;
    if (!pending || !after.includes(pending.rendered) || forgotten.times !== (this.input.forgets ?? forgotten.times)) return;
    // A stale compaction or retry must not publish against another turn's snapshot.
    const unchanged = this.initial?.file !== undefined && this.initial.file === fileVersion(this.path);
    const records = !pending.record.base && unchanged ? undefined : read(this.path);
    if (records) {
      const latest = records.findLast(r => r.audience === this.audience);
      if ((latest && digest(latest)) !== this.initial?.revision) return;
    }
    const quoting = oneLine(this.input.quoting ?? "");
    const quoted = { records: this.input.kept.filter(record => quoting.includes(oneLine(record.text))), omitted: 0 };
    const memory = [...this.input.shown, quoted].map(memoryProjectionManifest).flatMap(one => [...one.body, ...one.index]);
    const one: Sent = { audience: this.audience, ...opened, ...pending.record, previous: pending.record.base ? undefined : this.initial?.revision, memory: [...new Set(memory)], after };
    const line = JSON.stringify(redactEntry(one));
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      if (!one.base) {
        appendLine(this.path, line);
        return;
      }
      // A new base ends the chain before it, so the file stays as small as what is still sent.
      const others = records!.filter(other => other.audience !== this.audience);
      const recent = new Set([...new Set(others.map(other => other.audience).reverse())].slice(0, KEPT_AUDIENCES - 1));
      const temp = `${this.path}.${process.pid}.tmp`;
      writeFileSync(temp, others.filter(other => recent.has(other.audience)).map(other => `${JSON.stringify(other)}\n`).join("") + `${line}\n`, "utf8");
      renameSync(temp, this.path);
    } catch (error) {
      // Not worth a turn: the next one finds no chain, or a shorter one, and sends the whole tier.
      try { rmSync(this.path, { force: true }); } catch { /* the same fault; what is there is read as nothing */ }
      console.error(`[context] could not keep what was sent: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

/** Removes every kept context under an agent's directory (forget.ts). The next turn of each conversation sends it afresh. */
export function dropHostContexts(dir: string): void {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true }))
    if (entry.isFile() && entry.name.endsWith(SUFFIX)) rmSync(join(entry.parentPath, entry.name), { force: true });
}
