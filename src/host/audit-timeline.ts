/**
 * Settings → Audit's timeline (INV-2315, docs/111 §5): one read-only, time-ordered view of the audit acts across the
 * ledgers, each line put the same way — who, did what, to whom, when, from where — newest first, a page at a time,
 * filtered by person (as the one who acted or the one it was done to), sandbox, kind of act and time.
 *
 * It reads the files and changes nothing: there is no way to hide or edit a line here, because a line is the file's.
 * It shows nothing a reader could not see otherwise (docs/111 §5): a secret by its name, never its value; a sandbox by
 * its name, never what is in it; an approval as asked, granted or refused, never the command it was about; a memory
 * edit as made, never the text. Every value the config and the vault hold is redacted from what it returns as well.
 */

import { join } from "node:path";
import { ADMINISTRATION_LEDGER, type AdminItem } from "./admin-ledger.ts";
import { redactLine } from "./audit-export.ts";
import { ACTIVATIONS_LEDGER, type Covered, JoiningRecord } from "./audit-joining.ts";
import { ledgerSources, streamLines } from "./audit-package.ts";

/** One line of the timeline: the act put the same way whichever ledger holds it. */
export interface AuditRow {
  /** `<ledger>:<position>`: where the line is, which makes it unique and orders ties. */
  key: string;
  at: string;
  ledger: string;
  /** What was done, as `<area>.<verb>`: `people.role`, `desktop.opened`, `vault.read`. */
  act: string;
  /** Who did it: a roster id, `operator`, or an agent's id for what an agent did. */
  by?: string;
  byName?: string;
  /**
   * Who holds the sign-in `by` is, where an older line of the joining record kept the Admin's sign-in and not their roster id
   * (before the version after 0.5.33), and no Admin moved that sign-in since. The line is as it was written; this is said beside it.
   */
  byHolder?: string;
  byHolderName?: string;
  /** The person it was done to, by roster id, when it was done to a person. */
  person?: string;
  personName?: string;
  /** What else it was done to, by name: an agent, a secret, a door, a skill. Never a value. */
  subject?: string;
  requestedMode?: "always_ask" | "important_only";
  phase?: "requested" | "completed";
  requestId?: string;
  secretUse?: "host" | "sandbox";
  viaScope?: boolean;
  connectionId?: string;
  agentId?: string;
  fileId?: string;
  box?: string;
  boxName?: string;
  /** The person whose sandbox it was, when it was a personal sandbox: an agent's act is its person's to look up. */
  owner?: string;
  ownerName?: string;
  /** Joining: the role given, the departments (the one approved as a whole, or the person's own then), and whether its sub-departments were in it. */
  role?: string;
  departments?: string[];
  includeSub?: boolean;
  /** Joining, for an act on many: how many, how many were in already, and the first of them by name (`PEOPLE_SHOWN`). */
  count?: number;
  alreadyActive?: number;
  people?: Covered[];
  /** The directory did not list them when they were approved. */
  unlisted?: boolean;
  /** Why a directory sync was held: `empty`, `halved`, `many`. */
  held?: string;
  /** What it was and became, where that is a role or a setting's name: `viewer` → `driver`. */
  before?: string;
  after?: string;
  /** Where it came from: the address and the door. */
  address?: string;
  door?: string;
  /** A word more, where the ledger has one, as the ledger wrote it: a reason, a desktop's mode. */
  note?: string;
  /** How long a desktop was open, and whether a key or a button was pressed in it (`desktop.closed`). */
  seconds?: number;
  input?: boolean;
  /** When a line that had to wait was written (admin-ledger.ts): `at` is when the act happened. */
  recordedLate?: string;
  /** What an act on many things was done to, each by name (a bulk disposal of work, INV-2366). */
  items?: AdminItem[];
}

export interface AuditQuery {
  person?: string;
  box?: string;
  /** The area of the act (`people`, `desktop`, `vault`) or one act (`people.role`). */
  kind?: string;
  from?: string;
  to?: string;
  /** The `cursor` of the last row of the page before: the next page is older than it. */
  before?: string;
  limit?: number;
}

export interface AuditPage {
  rows: AuditRow[];
  /** Pass as `before` for the next page; absent on the last one. */
  next?: string;
  /** The areas of the acts in the window, before the kind filter: what the kind filter can choose. */
  kinds: string[];
  /** People the joining record names who are not on the roster, by the id their lines are found under: turned down, or removed. */
  former: { id: string; name: string }[];
}

/** How many of the people one act covered are named on its line; its count says the rest. The person looked for is always among them. */
export const PEOPLE_SHOWN = 50;

export interface TimelineNames {
  person(id: string): string | undefined;
  agent(id: string): { name: string; box?: string } | undefined;
  box(id: string): { name: string; owner?: string } | undefined;
  /** Who holds a sign-in now: asked only of an older joining line that kept one, and told apart from who the line names. */
  holder?(signIn: string): { id: string; name: string } | undefined;
}

type Line = Record<string, unknown>;
const text = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);
/** The items an act names, each with only the fields an item has, as strings. */
const itemsOf = (value: unknown): AdminItem[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const fields = ["kind", "title", "action", "outcome", "detail", "box", "agent"] as const;
  return value.filter((item): item is Line => typeof item === "object" && item !== null)
    .map(item => Object.fromEntries(fields.flatMap(field => (text(item[field]) === undefined ? [] : [[field, text(item[field])]]))) as unknown as AdminItem);
};

/** The ledgers the timeline reads, and how each line becomes a row. Undefined: not an act worth a line. */
const LEDGERS: Record<string, (line: Line, approvals: Map<string, string>, joining: JoiningRecord) => Omit<AuditRow, "key" | "at" | "ledger"> | undefined> = {
  [ADMINISTRATION_LEDGER]: line => ({
    act: text(line.act) ?? "administration", by: text(line.by), person: text(line.person), subject: text(line.subject) ?? text(line.agentId),
    ...(line.phase === "requested" || line.phase === "completed" ? { phase: line.phase, requestId: text(line.requestId),
      agentId: text(line.agentId), fileId: text(line.fileId), connectionId: text(line.connectionId) } : {}),
    box: text(line.box), boxName: text(line.boxName), before: text(line.before), after: text(line.after),
    address: text(line.address), door: text(line.door), note: text(line.reason), recordedLate: text(line.recordedLate), items: itemsOf(line.items),
    ...(line.act === "permissions.default" && (line.to === "always_ask" || line.to === "important_only") ? { requestedMode: line.to } : {}),
    ...(line.act === "personal-box.transfer" || line.act === "personal-box.sign-ins-cleared" ? { person: text(line.to), before: text(line.from) } : {}),
  }),
  "sign-ins.jsonl": line => ({
    act: `sign-in.${text(line.outcome) ?? "signed-in"}`, by: text(line.account), person: text(line.account),
    address: text(line.address), door: text(line.door), note: text(line.reason), ...(typeof line.seconds === "number" ? { seconds: line.seconds } : {}),
  }),
  "desktop-sessions.jsonl": line => ({
    act: `desktop.${text(line.event) ?? "opened"}`, by: text(line.person), person: text(line.person), box: text(line.box), subject: text(line.agent),
    door: text(line.via) ?? text(line.by), note: [text(line.mode), text(line.reason)].filter(Boolean).join(", ") || undefined,
    ...(typeof line.seconds === "number" ? { seconds: line.seconds } : {}), ...(typeof line.input === "boolean" ? { input: line.input } : {}),
  }),
  [ACTIVATIONS_LEDGER]: (line, _approvals, joining) => {
    const type = text(line.type) ?? "act", person = joining.about(line), people = joining.covered(line);
    const department = text((line.department as Line | undefined)?.name);
    const departments = department !== undefined ? [department] : Array.isArray(line.departments) ? line.departments.filter((name): name is string => text(name) !== undefined) : [];
    return {
      act: `activation.${type === "told" && line.delivered === false ? "not-told" : type}${type === "told" && (line.decision === "approved" || line.decision === "refused") ? `-${line.decision}` : ""}`,
      // Asking and the first sign-in are the person's own acts; a sync's are the directory's.
      by: text(line.by) ?? (type === "request" || type === "admitted" ? person : ["listed", "left", "hold"].includes(type) ? "sync" : undefined),
      person, note: text(line.why) ?? (type === "dismiss" ? text(line.reason) : undefined), door: text((line.source as Line | undefined)?.channelId),
      role: text(line.role), ...(departments.length > 0 ? { departments } : {}), ...(line.includeSub === true ? { includeSub: true } : {}),
      ...(people.length > 0 || typeof line.count === "number" ? { count: typeof line.count === "number" ? line.count : people.length, people } : {}),
      ...(typeof line.alreadyActive === "number" && line.alreadyActive > 0 ? { alreadyActive: line.alreadyActive } : {}),
      ...(type === "activate-person" && line.listed === false ? { unlisted: true } : {}), ...(type === "hold" ? { held: text(line.reason) } : {}),
    };
  },
  "org-skills.jsonl": line => ({
    act: `org-skill.${text(line.act) ?? "act"}`, by: text(line.by), subject: text(line.slug),
    after: typeof line.version === "number" ? `v${line.version}` : text(line.decision), note: text(line.reason),
  }),
  "vault-audit.jsonl": line => ({
    act: line.allowed === false ? "vault.read-refused" : "vault.read", by: text(line.agentId), subject: text(line.secretId),
    secretUse: line.where === "host" || line.where === "sandbox" ? line.where : undefined,
    viaScope: line.via === "scope" ? true : undefined,
  }),
  "policy.jsonl": (line, approvals) => {
    const kind = text(line.kind) ?? "";
    if (!kind.startsWith("approval-")) return undefined;
    const agent = text(line.agentId) ?? approvals.get(text(line.id) ?? "");
    if (kind === "approval-requested") return { act: "approval.asked", by: agent };
    return { act: `approval.${kind.slice("approval-".length)}`, by: text(line.by), subject: agent, note: text(line.reason) };
  },
  "memory-audit.jsonl": line => ({
    act: `memory.${text(line.action) ?? "edit"}`, by: text(line.by), subject: text(line.agentId), note: text(line.scope),
  }),
  "tokens.jsonl": line => ({
    act: `token.${text(line.event) ?? "act"}`, by: text(line.by), person: text(line.for), box: text(line.box), boxName: text(line.boxName),
    subject: [text(line.kind), text(line.label)].filter(Boolean).join(" ") || undefined, note: text(line.reason),
  }),
};

export const TIMELINE_LEDGERS = Object.keys(LEDGERS);

/** The cursor a row is paged by: newest first, ties by where the line is. */
const cursorOf = (row: Pick<AuditRow, "at" | "key">) => `${row.at}|${row.key}`;
/** Whether a row comes after the cursor in the timeline's order: older, or as old and earlier in the order of keys. */
const olderThan = (row: Pick<AuditRow, "at" | "key">, cursor: { at: string; key: string }) => row.at < cursor.at || (row.at === cursor.at && row.key < cursor.key);
const newer = (a: AuditRow, b: AuditRow) => (a.at === b.at ? (a.key < b.key ? 1 : a.key > b.key ? -1 : 0) : a.at < b.at ? 1 : -1);

/**
 * One page of the timeline. Reads every ledger through once, keeping only the rows the filters let through, so what is
 * held is the window's rows, not the files.
 */
export async function auditTimeline(home: string, query: AuditQuery, names: TimelineNames, held: ReadonlyMap<string, string> = new Map()): Promise<AuditPage> {
  const from = query.from !== undefined ? Date.parse(query.from) : Number.NEGATIVE_INFINITY;
  const to = query.to !== undefined ? Date.parse(query.to) : Number.POSITIVE_INFINITY;
  const limit = Math.min(Math.max(Math.trunc(query.limit ?? 50), 1), 200);
  const rows: AuditRow[] = [];
  const kinds = new Set<string>();
  const approvals = new Map<string, string>();
  const skillVersions = new Map<string, number>();
  const cursor = query.before === undefined ? undefined : { at: query.before.slice(0, query.before.indexOf("|")), key: query.before.slice(query.before.indexOf("|") + 1) };
  const joining = await JoiningRecord.read(home), called = joining.names();
  // Somebody the roster no longer holds is still called what the joining record called them.
  const named: TimelineNames = { ...names, person: id => names.person(id) ?? called.get(id) };
  for (const [ledger, shape] of Object.entries(LEDGERS)) {
    let position = 0;
    for await (const raw of streamLines(ledgerSources(join(home, ledger)))) {
      position += 1;
      let line: Line;
      try { line = JSON.parse(raw) as Line; } catch { continue; }
      if (ledger === "policy.jsonl" && line.kind === "approval-requested" && typeof line.id === "string" && typeof line.agentId === "string") approvals.set(line.id, line.agentId);
      // A date filter can hide the preceding release. Follow ledger order, never
      // infer version minus one or confuse the rollback source with its predecessor.
      let prior: number | undefined;
      if (ledger === "org-skills.jsonl" && typeof line.slug === "string") {
        if (line.act === "update" || line.act === "rollback") prior = skillVersions.get(line.slug);
        if (line.act === "withdraw") skillVersions.delete(line.slug);
        if (line.act === "publish" || line.act === "update" || line.act === "rollback") {
          if (typeof line.version === "number") skillVersions.set(line.slug, line.version);
          else skillVersions.delete(line.slug);
        }
      }
      const at = text(line.at);
      if (at === undefined || Number.isNaN(Date.parse(at)) || Date.parse(at) < from || Date.parse(at) > to) continue;
      const shaped = shape(line, approvals, joining);
      if (shaped === undefined) continue;
      if (prior !== undefined) shaped.before = "v" + prior;
      const row = withNames({ key: `${ledger}:${position}`, at, ledger, ...defined(shaped) }, named);
      if (ledger === ACTIVATIONS_LEDGER && row.by !== undefined && names.person(row.by) === undefined) {
        const holder = names.holder?.(row.by);
        if (holder !== undefined && joining.heldSince(row.by, holder.id, at)) { row.byHolder = holder.id; row.byHolderName = holder.name; }
      }
      if (query.person !== undefined && ![row.by, row.byHolder, row.person, row.owner].includes(query.person) && !row.people?.some(each => each.id === query.person)) continue;
      if (query.box !== undefined && row.box !== query.box && !row.items?.some(item => item.box === query.box)) continue;
      kinds.add(row.act.split(".")[0]!);
      if (query.kind !== undefined && row.act !== query.kind && !row.act.startsWith(`${query.kind}.`)) continue;
      if (cursor !== undefined && !olderThan(row, cursor)) continue;
      rows.push(row);
    }
  }
  rows.sort(newer);
  const page = rows.slice(0, limit).map(row => redacted(withPeople(row, named, query.person), held));
  return { rows: page, ...(rows.length > limit ? { next: cursorOf(page.at(-1)!) } : {}), kinds: [...kinds].sort(),
    former: [...called].filter(([id]) => names.person(id) === undefined).map(([id, name]) => ({ id, name })) };
}

/** The fields a ledger had: an absent one is not written as undefined. */
const defined = <T extends object>(row: T): T => Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined)) as T;

/** Names for the ids a row holds, as the page shows them; an agent's line takes the agent's sandbox. */
function withNames(row: AuditRow, names: TimelineNames): AuditRow {
  const agentBy = row.by !== undefined ? names.agent(row.by) : undefined;
  const agentSubject = row.subject !== undefined ? names.agent(row.subject) : undefined;
  const agent = agentBy ?? agentSubject;
  const box = row.box ?? agent?.box;
  const out: AuditRow = { ...row };
  if (row.by !== undefined) { const name = agentBy?.name ?? names.person(row.by); if (name !== undefined) out.byName = name; }
  if (row.person !== undefined) { const name = names.person(row.person); if (name !== undefined) out.personName = name; }
  if (agentSubject !== undefined) out.subject = agentSubject.name;
  if (box !== undefined) {
    const entry = names.box(box);
    out.box = box;
    if (row.boxName !== undefined || entry !== undefined) out.boxName = row.boxName ?? entry!.name;
    if (entry?.owner !== undefined) { out.owner = entry.owner; const name = names.person(entry.owner); if (name !== undefined) out.ownerName = name; }
  }
  return out;
}

/** The people an act covered, each by name, and no more of them than a line can show: the one looked for first. */
function withPeople(row: AuditRow, names: TimelineNames, wanted: string | undefined): AuditRow {
  if (row.people === undefined) return row;
  const people = [...row.people.filter(each => each.id === wanted), ...row.people.filter(each => each.id !== wanted)].slice(0, PEOPLE_SHOWN);
  return { ...row, people: people.map(({ id, name }) => { const now = names.person(id) ?? name; return { id, ...(now !== undefined ? { name: now } : {}) }; }) };
}

/** A row with every held value taken out, field by field. */
function redacted(row: AuditRow, held: ReadonlyMap<string, string>): AuditRow {
  return JSON.parse(redactLine(JSON.stringify(row), held).text) as AuditRow;
}
