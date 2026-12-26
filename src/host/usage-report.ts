/**
 * Where the tokens went, cut any way a person asks (INV-3563).
 *
 * Everything here is one selection of facts added up differently. A fact is a call, or a sum of calls compaction left
 * (usage-history.ts), and it is in the selection once or not at all, so the total, the trend, each grouping, the ranking
 * and an execution tree cannot disagree: they are the same facts.
 *
 * Who may see what is settled first, before anything is added up: a fact whose agent the reader may not see keeps its
 * tokens and loses its names and ids. No figure, option, filter or id made after that can say what was hidden.
 *
 * What is not known is said, never filled in: a call with no source is unlinked, a cache nobody reported is outside the
 * hit rate, a model with no price is outside the money, and each is counted.
 */

import { priceOf, type Rates } from "./spend.ts";
import { cacheKnown, isUse, type UsageRecord } from "./usage.ts";
import type { UsageSum } from "./usage-history.ts";
import type { UsageOrigin, UsageRole, UsageSource } from "./usage-source.ts";

export const DIMENSIONS = ["origin", "work", "role", "agent", "engine", "kind", "provider", "model", "env", "experiment", "arm", "box", "door"] as const;
export type Dimension = (typeof DIMENSIONS)[number];
export type Filters = Partial<Record<Dimension, readonly string[]>>;

/** Stands for whatever the reader may not see. Not an id: no agent, work or task is called this. */
export const HIDDEN = "(hidden)";
/** Where a source came from: written with the call, found by its id in the routine and request records, or neither. */
type Basis = "recorded" | "found" | "none";
type Origin = UsageOrigin | "unlinked";

interface Fact {
  row: UsageRecord | UsageSum;
  calls: number;
  at: number;
  /** The moment it counts at: when it happened, or when its work began. */
  when: number;
  origin: Origin;
  root?: string;
  work: string;
  role: UsageRole;
  node: string;
  parent?: string;
  basis: Basis;
  agent: string;
  hidden: boolean;
  known: { read: boolean; write: boolean };
  money?: number;
  /** A shared turn's call: the pieces of work it serves that this reader may see, and how many it serves in all. */
  serves?: { roots: string[]; n: number };
  /** Where it ran and who asked, as recorded, whoever is reading: for following the chain before anything is hidden. Never shown. */
  real: { node: string; parent?: string };
}

export interface Figures {
  /** Requests, routine runs and the like: distinct roots. */
  works: number;
  /** Turns begun and engines started, however many calls each made. */
  starts: number;
  calls: number;
  tokens: number;
  /** All input, and the parts of it the provider told apart. */
  input: number; cacheRead: number; cacheWrite: number;
  /** Input whose cache part nobody reported. */
  cacheUnknown: number;
  output: number;
  /** Cache reads over input, of the calls that reported it. Absent when none did. */
  hit?: number;
  /** Calls that came back with no usable count, and engines whose calls do not pass this host. */
  uncounted: number; outside: number;
  /** Present for a reader who may see money: what is priced, and the tokens no price covers. */
  money?: number; unpriced?: number;
}

export interface WorldNames {
  /** This reader reads everything: what no record says the owner of is theirs to see as well. */
  all?: boolean;
  /** Whether this reader may read the agent. An agent that no longer exists is not known to be readable. */
  mayRead: (agentId: string) => boolean;
  /** What the records of runs and requests say a root is, and whether this reader may read it there: absent when the record does not say whose it is. */
  find: (root: string) => { origin: UsageOrigin; routine?: string; mayRead?: boolean } | undefined;
  forkParent: (agentId: string, conversation: string) => string | undefined;
  /** A name for a routine or request the reader may see. */
  workName: (work: { root?: string; routine?: string }) => string | undefined;
}

export interface Selection {
  from?: number;
  to?: number;
  timeZone: string;
  /** `when`: a call counts at its own time. `work`: all of a piece of work counts at the moment it began. */
  by: "when" | "work";
  filters: Filters;
}

/** How many executions are listed under one turn. */
const BELOW = 100;
const placeOf = (agentId: string, conversation: string) => `at:${agentId}/${conversation}`;
/** Upkeep that serves every piece of work in a conversation or a memory, made outside any turn. */
const SHARED_KINDS = new Set(["memory", "steward", "handoff", "recap"]);
/** Every kind of call made beside a turn's own rounds. With no turn on record, the kind is all that says what it was for. */
const BESIDE_KINDS = new Set([...SHARED_KINDS, "summarize", "select", "review", "brief"]);

function roleOf(row: UsageRecord | UsageSum): UsageRole {
  return row.source?.role ?? (row.kind === "delegate" ? "delegate" : row.forkId !== undefined || row.conversation?.startsWith("fork/") ? "fork" : "main");
}

export function factsOf(rows: readonly (UsageRecord | UsageSum)[], world: WorldNames, by: Selection["by"], rates?: Rates): Fact[] {
  const used = rows.filter(row => isUse(row as UsageRecord));
  // A root's origin is said by its own main turns, the earliest first; a colleague or an engine was only told the root.
  const origins = new Map<string, { at: string; origin: UsageOrigin; routine?: string; main: boolean }>(), turns = new Map<string, UsageSource>();
  for (const { source, at, turnId } of used) {
    if (!source) continue;
    if (turnId !== undefined) turns.set(turnId, source);
    if (source.root === undefined || source.origin === undefined || source.origin === "shared") continue;
    const held = origins.get(source.root), main = source.role === "main";
    if (!held || (main && !held.main) || (main === held.main && at < held.at))
      origins.set(source.root, { at, origin: source.origin, main, ...(source.routine ?? held?.routine ? { routine: source.routine ?? held!.routine! } : {}) });
  }
  const found = new Map<string, ReturnType<WorldNames["find"]>>(), readable = new Map<string, boolean>();
  const find = (root: string) => { if (!found.has(root)) found.set(root, world.find(root)); return found.get(root); };
  const mayRead = (id: string) => { let may = readable.get(id); if (may === undefined) { may = world.mayRead(id); readable.set(id, may); } return may; };

  const linked = used.map(row => {
    const source = row.source ?? (row.turnId === undefined ? undefined : turns.get(row.turnId)), root = source?.root ?? row.workId;
    const told = root === undefined ? undefined : origins.get(root), looked = told || root === undefined ? undefined : find(root), known = told ?? looked;
    const origin: Origin = source?.origin === "shared" ? "shared" : known?.origin ?? source?.origin
      ?? (row.kind === "guest" ? "request" : root === undefined && row.turnId === undefined && SHARED_KINDS.has(row.kind ?? "") ? "shared" : "unlinked");
    const basis: Basis = origin === "unlinked" ? "none" : source || told ? "recorded" : "found";
    // What serves several pieces of work belongs to none of them: it has no root, so no tree, run or list of calls can take it in.
    const own = origin === "unlinked" || origin === "shared" ? {} : { root: root ?? row.turnId };
    return { row, source, origin, basis, role: roleOf(row), ...own, routine: "root" in own ? source?.routine ?? known?.routine : undefined };
  });

  // Whose a piece of work is, is said by its own record or by a turn the host wrote down as its main one. Somebody who only
  // helped with it says nothing about that: with neither on file, nobody is shown whose it is.
  const leads = new Map<string, Set<string>>(), roots = new Set<string>(), began = new Map<string, number>();
  for (const { row, source, root, origin } of linked) {
    // A piece of work a shared turn took in is on record by that alone, with no call of its own (INV-3588).
    if (origin === "shared") for (const work of source?.works ?? []) roots.add(work);
    if (root === undefined) continue;
    const at = Date.parse(row.at);
    roots.add(root);
    if (!(began.get(root)! <= at)) began.set(root, at);
    if ((source?.role === "main" && source.root === root) || root === row.turnId) leads.set(root, (leads.get(root) ?? new Set()).add(row.agentId));
  }
  const seesWork = new Map([...roots].map(root => {
    if (world.all) return [root, true] as const;
    const record = find(root), led = [...(leads.get(root) ?? [])];
    return [root, record?.mayRead !== false && led.every(mayRead) && (record?.mayRead === true || led.length > 0)] as const;
  }));

  return linked.map(({ row, source, origin, basis, role, root, routine }) => {
    const conversation = row.conversation ?? "", seen = mayRead(row.agentId), workSeen = root === undefined ? seen : seesWork.get(root) === true;
    const asked = source?.parent ?? (role === "delegate" ? { agentId: row.agentId, conversation }
      : role === "fork" ? (parent => parent === undefined ? undefined : { agentId: row.agentId, conversation: parent })(world.forkParent(row.agentId, conversation)) : undefined);
    const from = seen ? asked : undefined, node = role === "delegate" ? `job:${source?.job ?? "unknown"}` : placeOf(row.agentId, conversation);
    const at = Date.parse(row.at), summed = "calls" in row, money = rates && priceOf(row, rates);
    const works = origin === "shared" ? source?.works : undefined;
    return {
      ...(works ? { serves: { roots: works.filter(work => seesWork.get(work) === true), n: works.length } } : {}),
      row, at, when: by === "work" && root !== undefined ? began.get(root)! : at, calls: row.kind === "anomaly" ? 0 : summed ? row.calls : 1,
      origin, basis, role, hidden: !seen, agent: seen ? row.agentId : HIDDEN,
      ...(root !== undefined ? { root: workSeen ? root : HIDDEN } : {}),
      work: !workSeen ? HIDDEN : routine !== undefined ? `routine:${routine}` : root !== undefined ? `root:${root}` : `origin:${origin}`,
      node: seen ? node : HIDDEN, real: { node, ...(asked ? { parent: placeOf(asked.agentId, asked.conversation) } : {}) },
      ...(seen && from ? { parent: mayRead(from.agentId) ? placeOf(from.agentId, from.conversation) : HIDDEN } : {}),
      known: "known" in row ? row.known : { read: cacheKnown(row, "cacheRead"), write: cacheKnown(row, "cacheWrite") },
      ...(money !== undefined ? { money } : {}),
    };
  });
}

function valueIn(fact: Fact, dimension: Dimension): string {
  const { row } = fact;
  switch (dimension) {
    case "origin": return fact.origin;
    case "work": return fact.work;
    case "role": return fact.role;
    case "agent": return fact.agent;
    case "engine": return row.engine ?? "";
    case "kind": return row.kind === "anomaly" ? "delegate" : row.kind ?? "";
    case "provider": return row.provider;
    case "model": return row.model;
    case "env": case "experiment": case "arm": return row.labels?.[dimension] ?? "";
    case "box": case "door": return fact.hidden ? HIDDEN : row[dimension] ?? "";
  }
}

const tokensOf = (row: UsageRecord | UsageSum) => row.inputTokens + row.outputTokens + row.cacheReadTokens + row.cacheWriteTokens;

/** One set of facts added up. Every number on the page comes from here. */
export function figures(facts: readonly Fact[], priced: boolean): Figures {
  const works = new Set<string>(), starts = new Set<string>();
  const sum = { calls: 0, tokens: 0, input: 0, cacheRead: 0, cacheWrite: 0, cacheUnknown: 0, output: 0, uncounted: 0, outside: 0 };
  let knownInput = 0, knownRead = 0, money = 0, unpriced = 0;
  for (const fact of facts) {
    const { row } = fact, input = row.inputTokens + row.cacheReadTokens + row.cacheWriteTokens;
    if (fact.root !== undefined) works.add(fact.root);
    if (fact.role === "delegate") starts.add(fact.hidden ? HIDDEN : fact.node); else if (row.turnId !== undefined) starts.add(row.turnId);
    sum.calls += fact.calls; sum.tokens += tokensOf(row); sum.input += input; sum.output += row.outputTokens;
    sum.cacheRead += row.cacheReadTokens; sum.cacheWrite += row.cacheWriteTokens;
    if (fact.known.read) { knownInput += input; knownRead += row.cacheReadTokens; } else sum.cacheUnknown += row.inputTokens;
    if (row.kind === "anomaly") sum.outside++;
    else if (row.metering === "missing" || row.metering === "invalid") sum.uncounted += fact.calls;
    if (fact.money !== undefined) money += fact.money; else unpriced += tokensOf(row);
  }
  return { works: works.size, starts: starts.size, ...sum, ...(knownInput > 0 ? { hit: knownRead / knownInput } : {}), ...(priced ? { money, unpriced } : {}) };
}

function grouped(facts: readonly Fact[], keyOf: (fact: Fact) => string): Map<string, Fact[]> {
  const groups = new Map<string, Fact[]>();
  for (const fact of facts) { const key = keyOf(fact), held = groups.get(key); if (held) held.push(fact); else groups.set(key, [fact]); }
  return groups;
}
const heaviest = <T extends { tokens: number }>(rows: T[]): T[] => rows.sort((a, b) => b.tokens - a.tokens);

/** The middle and the ninth in ten of what each piece of work used, and the most any did. */
function spread(facts: readonly Fact[]): { median: number; p90: number; most: number } | undefined {
  const each = [...grouped(facts.filter(fact => fact.root !== undefined && fact.root !== HIDDEN), fact => fact.root!).values()]
    .map(own => own.reduce((all, fact) => all + tokensOf(fact.row), 0)).sort((a, b) => a - b);
  if (each.length === 0) return undefined;
  const middle = each.length >> 1;
  return { median: each.length % 2 ? each[middle]! : (each[middle - 1]! + each[middle]!) / 2, p90: each[Math.ceil(each.length * 0.9) - 1]!, most: each.at(-1)! };
}

const matches = (filters: Filters, except?: Dimension) => (fact: Fact) =>
  DIMENSIONS.every(dimension => dimension === except || filters[dimension] === undefined || filters[dimension]!.includes(valueIn(fact, dimension)));

function select(facts: readonly Fact[], selection: Selection): Fact[] {
  // A time that cannot be read is in every window: leaving it out would lower a total and say nothing.
  return facts.filter(({ when }) => Number.isNaN(when) || (when >= (selection.from ?? -Infinity) && when < (selection.to ?? Infinity)));
}

/** A window cut into hours, days or months by its length, named as they read in one time zone. Every step is there, also one with nothing in it. */
export function calendar(first: number, last: number, timeZone: string): { step: "hour" | "day" | "month"; names: string[]; nameOf: (time: number) => string } {
  const days = (last - first) / 86_400_000, step = days <= 2 ? "hour" as const : days <= 120 ? "day" as const : "month" as const;
  const format = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit",
    ...(step === "month" ? {} : { day: "2-digit" }), ...(step === "hour" ? { hour: "2-digit", hourCycle: "h23" } : {}) });
  const known = new Map<number, string>();
  const nameOf = (time: number): string => {
    const quarter = Math.floor(time / 900_000), held = known.get(quarter);
    if (held !== undefined) return held;
    const name = format.format(quarter * 900_000).replace(", ", " ");
    known.set(quarter, name);
    return name;
  };
  const names = new Set<string>();
  for (let time = first; time <= last; time += step === "hour" ? 1_800_000 : 43_200_000) names.add(nameOf(time));
  return { step, names: [...names.add(nameOf(last))], nameOf };
}

/** The trend, each step split by origin. Empty steps are there: a day with nothing is a fact, not a gap. */
function trend(facts: readonly Fact[], { from, to, timeZone }: Selection) {
  const times = facts.map(fact => fact.when).filter(when => !Number.isNaN(when));
  if (times.length === 0) return { step: "day" as const, points: [] };
  const least = (a: number, b: number) => Math.min(a, b), most = (a: number, b: number) => Math.max(a, b);
  const first = from ?? times.reduce(least), { step, names, nameOf } = calendar(first, Math.max(first, to === undefined ? times.reduce(most) : to - 1), timeZone);
  const points = new Map<string, Record<string, number>>(names.map(name => [name, {}]));
  for (const fact of facts) {
    if (Number.isNaN(fact.when)) continue;
    const point = points.get(nameOf(fact.when)) ?? {};
    point[fact.origin] = (point[fact.origin] ?? 0) + tokensOf(fact.row);
    points.set(nameOf(fact.when), point);
  }
  return { step, points: [...points].sort(([a], [b]) => (a < b ? -1 : 1)).map(([at, origins]) => ({ at, origins })) };
}

const RANKED = 50;
const RUNS = 100;
const CALLS = 200;

/** A list cut to what is drawn, and what was cut: how many, and their tokens, so the rows and the rest are the total. */
function firstOf<K extends string, T extends { tokens: number }>(name: K, rows: T[], most = RANKED) {
  const rest = rows.slice(most);
  return { [name]: rows.slice(0, most), [`${name}Rest`]: { n: rest.length, tokens: rest.reduce((all, row) => all + row.tokens, 0) } } as Record<K, T[]> & Record<`${K}Rest`, { n: number; tokens: number }>;
}

/** The filters whose value nothing this reader may see has any more: what they named was taken from them, or its records are gone. */
export function goneFilters(facts: readonly Fact[], filters: Filters): Dimension[] {
  return DIMENSIONS.filter(dimension => filters[dimension]?.some(value => !facts.some(fact => valueIn(fact, dimension) === value)));
}

export function usageReport(facts: readonly Fact[], selection: Selection, group: Dimension, world: WorldNames, priced: boolean) {
  const inTime = select(facts, selection), chosen = inTime.filter(matches(selection.filters));
  const nameOf = (work: string, own: readonly Fact[]) => {
    if (work === HIDDEN) return undefined;
    return work.startsWith("routine:") ? world.workName({ routine: work.slice(8) }) : work.startsWith("root:") ? world.workName({ root: own[0]!.root! }) : undefined;
  };
  const line = (value: string, own: Fact[]) => ({ value, ...figures(own, priced) });
  const ranking = heaviest([...grouped(chosen, fact => fact.work)].map(([work, own]) => {
    const lead = own.find(fact => fact.role === "main") ?? own[0]!, name = nameOf(work, own), each = spread(own);
    return { ...line(work, own), ...(name ? { name } : {}), origin: work === HIDDEN ? "" : lead.origin, agent: work === HIDDEN ? HIDDEN : lead.agent,
      last: own.reduce((latest, fact) => Math.max(latest, fact.at), 0), ...(each ? { each } : {}) };
  }));
  // Work this reader may see that only shared turns served: it has no figure of its own, and is listed so it can be opened.
  const own = new Set(chosen.map(fact => fact.root)), served = new Map<string, Fact[]>();
  for (const fact of chosen) for (const root of fact.serves?.roots ?? []) if (!own.has(root)) served.set(root, [...(served.get(root) ?? []), fact]);
  const sharedOnly = [...served].map(([root, of]): (typeof ranking)[number] & { sharedOnly: true } => {
    const name = world.workName({ root });
    return { ...line(`root:${root}`, []), ...(name ? { name } : {}), origin: world.find(root)?.origin ?? "", agent: of[0]!.agent,
      last: of.reduce((latest, fact) => Math.max(latest, fact.at), 0), sharedOnly: true };
  });
  const linked = chosen.filter(fact => fact.origin !== "unlinked"), each = spread(chosen);
  // Each filter's own choices ignore that filter, or picking one value would take the others away.
  const options = Object.fromEntries(DIMENSIONS.filter(dimension => dimension !== "work").map(dimension =>
    [dimension, heaviest([...grouped(inTime.filter(matches(selection.filters, dimension)), fact => valueIn(fact, dimension))]
      .map(([value, own]) => ({ value, tokens: own.reduce((all, fact) => all + tokensOf(fact.row), 0) })))]));
  return {
    totals: figures(chosen, priced), ...(each ? { each } : {}),
    linked: { calls: linked.reduce((all, fact) => all + fact.calls, 0), tokens: linked.reduce((all, fact) => all + tokensOf(fact.row), 0),
      found: chosen.filter(fact => fact.basis === "found").reduce((all, fact) => all + tokensOf(fact.row), 0) },
    summed: chosen.filter(fact => "calls" in fact.row).reduce((all, fact) => all + fact.calls, 0),
    /** Calls made beside the turns with no turn on record, by what each was for. They are in the totals above, under shared or not linked. */
    beside: heaviest([...grouped(chosen.filter(fact => fact.root === undefined && fact.row.turnId === undefined && BESIDE_KINDS.has(fact.row.kind ?? "")), fact => fact.row.kind!)]
      .map(([value, own]) => ({ value, calls: own.reduce((all, fact) => all + fact.calls, 0), tokens: own.reduce((all, fact) => all + tokensOf(fact.row), 0) }))),
    unpricedModels: priced ? [...new Set(chosen.filter(fact => fact.money === undefined && tokensOf(fact.row) > 0).map(fact => fact.row.model))].sort() : [],
    trend: trend(chosen, selection),
    group, ...firstOf("groups", heaviest([...grouped(chosen, fact => valueIn(fact, group))].map(([value, own]) => {
      const name = group === "work" ? nameOf(value, own) : undefined;
      return { ...line(value, own), ...(name ? { name } : {}) };
    }))),
    ...firstOf<"ranking", (typeof ranking)[number] & { sharedOnly?: true }>("ranking", [...ranking, ...sharedOnly]),
    options,
    /** What each agent was called when it was last used, for one the page no longer has. */
    names: Object.fromEntries(chosen.filter(fact => !fact.hidden).sort((a, b) => a.at - b.at).map(fact => [fact.agent, fact.row.agentName])),
  };
}

/** The runs of one routine in the selection, latest first. One request is one run, and has no list. */
export function runsOfWork(facts: readonly Fact[], selection: Selection, work: string, priced: boolean) {
  const own = select(facts, selection).filter(matches(selection.filters)).filter(fact => fact.work === work && work !== HIDDEN && fact.root !== undefined);
  const runs = [...grouped(own, fact => fact.root!)].map(([root, of]) => ({ root, at: of.reduce((first, fact) => Math.min(first, fact.at), Infinity), ...figures(of, priced) }));
  return { total: runs.length, totals: figures(own, priced), ...firstOf("runs", runs.sort((a, b) => b.at - a.at), RUNS) };
}

export interface TreeNode {
  id: string; parent?: string; role: UsageRole; agent: string; conversation?: string; engine?: string;
  /** This execution's own use, and with everything under it. */
  own: Figures; within: Figures;
  kinds: { value: string; tokens: number }[];
  /** Its parent is not on record: it stands at the top, and says so. */
  loose?: true;
}

export interface SharedTurn {
  /** Absent when the reader may not see whose turn it was. */
  turn?: string;
  agent: string; at: number; calls: number; tokens: number;
  /** The other pieces of work it served. A number only: whose they are is not this page's to say. */
  others: number;
}

/**
 * The turns that took this piece of work in together with others (INV-3588), earliest first. Their tokens are under "shared" and
 * in no figure of this work: no record says how much of a call served which. Which other work is never said, only how many.
 */
function sharedTurns(facts: readonly Fact[], selection: Selection, root: string): SharedTurn[] {
  const { origin: _origin, work: _work, ...filters } = selection.filters;
  const own = select(facts, selection).filter(matches(filters)).filter(fact => fact.row.turnId !== undefined && fact.serves?.roots.includes(root));
  return [...grouped(own, fact => fact.row.turnId!)].map(([turn, of]) => ({ ...(of[0]!.hidden ? {} : { turn }), agent: of[0]!.agent, at: of.reduce((first, fact) => Math.min(first, fact.at), Infinity),
    calls: of.reduce((all, fact) => all + fact.calls, 0), tokens: of.reduce((all, fact) => all + tokensOf(fact.row), 0), others: of[0]!.serves!.n - 1 })).sort((a, b) => a.at - b.at);
}

/**
 * Who ran in a piece of work and who asked each of them: the one place that shape is read off the records (INV-3591). The
 * usage page's tree and the list under a turn's calls both come from here, so they cannot name different executions.
 * `real`: by what the record says, before anything is hidden from a reader; else as this reader sees it, with what it may
 * not read as one nameless member under the lead.
 */
function chainOf(every: readonly Fact[], real = false): { members: Map<string, Fact[]>; up: Map<string, string>; lead?: string } {
  const members = grouped(every, fact => (real ? fact.real.node : fact.node)), up = new Map<string, string>();
  const lead = every.find(fact => fact.role === "main" && !fact.hidden)?.node;
  for (const [id, own] of members) {
    const parent = id === HIDDEN ? lead : own.map(fact => (real ? fact.real.parent : fact.parent)).find(one => one !== undefined);
    if (parent !== undefined && parent !== id) up.set(id, parent === HIDDEN && !members.has(HIDDEN) ? lead ?? id : parent);
  }
  // Whoever asked may have no call of their own on file; it stands in the tree with nothing used.
  for (const parent of [...up.values()]) if (!members.has(parent)) members.set(parent, []);
  for (const id of members.keys()) { // a loop in the record is cut where it closes
    const path = new Set([id]);
    for (let at = up.get(id); at !== undefined; at = up.get(at)) { if (path.has(at)) { up.delete(id); break; } path.add(at); }
  }
  return { members, up, ...(lead !== undefined ? { lead } : {}) };
}

export interface Below {
  id: string;
  /** Absent at the top of a piece of work. */
  parent?: string;
  depth: number; role: UsageRole; agent: string; conversation?: string; engine?: string;
  /** What the record names each start of it, and the turn and tool call that started it: not those of a parent this reader may not read. None for what it may not read itself. */
  started: { execution?: string; turn?: string; step?: string }[];
  /** No record says which turn started it: it is listed under every turn of the place that asked for it, and says so. */
  unplaced?: true;
  /** First and last call. Absent when it has no call on file. */
  at?: number; until?: number;
  calls: number; tokens: number;
}

/** The rows of a chain as one reader sees them, and for each it may read, the facts the row stands for. */
interface Listed { rows: Below[]; truncated: boolean; of: Map<string, Fact[]>; members: Map<string, Fact[]> }
type Place = (id: string, under: string | undefined, turns: ReadonlySet<string> | null, depth: number) => void;

/**
 * Lists a chain from wherever `begin` starts it, all the way down. The chain is followed as recorded first, and only then
 * is anything hidden: what this reader may not read, at whatever depth and whatever it started in turn, adds up to one
 * line with no name, as in the tree. Hiding first would lose what a hidden execution started, because that names the
 * hidden one's turn and not the one asked about.
 */
function listChain(every: readonly Fact[], top: string | undefined, begin: (to: { place: Place; below: Place; tops: string[] }) => void): Listed {
  const { members, up, lead } = chainOf(every, true), shown: Below[] = [], behind: Below[] = [], unseen: Fact[] = [], of = new Map<string, Fact[]>();
  let truncated = false;
  const figuresOf = (facts: readonly Fact[]) => {
    const times = facts.map(fact => fact.at).filter(at => !Number.isNaN(at));
    return { ...(times.length > 0 ? { at: times.reduce((a, b) => Math.min(a, b)), until: times.reduce((a, b) => Math.max(a, b)) } : {}),
      calls: facts.reduce((n, fact) => n + fact.calls, 0), tokens: facts.reduce((n, fact) => n + tokensOf(fact.row), 0) };
  };
  // `turns`: the turns of the parent that count here; null when the parent has no call on file to say, or everything is asked for. `under`: the line it is shown beneath.
  const place = (id: string, under: string | undefined, turns: ReadonlySet<string> | null, depth: number, list: Below[]): void => {
    const all = members.get(id) ?? [], mine = all.filter(fact => turns === null || fact.row.source?.turn === undefined || turns.has(fact.row.source.turn));
    if (all.length > 0 && mine.length === 0) return;
    const next = mine.length === 0 ? null : new Set(mine.flatMap(fact => fact.row.turnId ?? []));
    // One with no call on file is hidden when those it asked say their parent is: nothing else on record speaks of it.
    if (all.length > 0 ? all[0]!.hidden : [...members.values()].some(them => them.some(fact => fact.real.parent === id && (fact.hidden || fact.parent === HIDDEN)))) {
      unseen.push(...mine);
      below(id, HIDDEN, next, 1, behind);
      return;
    }
    if (shown.length + behind.length >= BELOW) { truncated = true; return; }
    const first = mine[0], at = /^at:([^/]*)\/(.*)$/.exec(id);
    const started = [...new Map(mine.flatMap(({ row: { source } }) => (source?.execution ?? source?.job ?? source?.turn ?? source?.step) === undefined ? []
      : [{ ...(source!.execution ?? source!.job ? { execution: source!.execution ?? source!.job! } : {}),
          ...(under !== HIDDEN && source!.turn ? { turn: source!.turn } : {}), ...(under !== HIDDEN && source!.step ? { step: source!.step } : {}) }])
      .map(one => [JSON.stringify(one), one])).values()];
    list.push({
      id, ...(under !== undefined ? { parent: under } : {}), depth, role: first?.role ?? "main", agent: first?.agent ?? at?.[1] ?? HIDDEN,
      ...(at ? { conversation: at[2]! } : {}), ...(first?.row.engine ? { engine: first.row.engine } : {}),
      started, ...(turns !== null && mine.length > 0 && mine.every(fact => fact.row.source?.turn === undefined) ? { unplaced: true as const } : {}), ...figuresOf(mine),
    });
    of.set(id, mine);
    below(id, id, next, depth + 1, list);
  };
  const below = (parent: string, under: string | undefined, turns: ReadonlySet<string> | null, depth: number, list: Below[]): void => {
    for (const id of members.keys()) if (up.get(id) === parent && !truncated) place(id, under, turns, depth, list);
  };
  begin({ place: (...at) => place(...at, shown), below: (...at) => below(...at, shown), tops: [...members.keys()].filter(id => !up.has(id)) });
  const under = lead ?? top;
  const nameless: Below[] = unseen.length + behind.length === 0 ? [] : [{ id: HIDDEN, ...(under !== undefined ? { parent: under } : {}), depth: 0, role: unseen[0]?.role ?? "main", agent: HIDDEN, started: [], ...figuresOf(unseen) }];
  return { rows: [...shown, ...nameless, ...behind], truncated, of, members };
}

/**
 * What ran under one turn, all the way down, each under whoever asked for it. An execution belongs to the turn its record
 * names; one whose record names another turn is not listed. `received`: of the fork ids given, those this work has on record.
 */
export function belowTurn(facts: readonly Fact[], turn: { agentId: string; conversation: string; turnId: string }, receipts: readonly string[] = []): { children: Below[]; truncated: boolean; received: { execution: string; id: string }[] } {
  const own = turnFact(facts, turn), received: { execution: string; id: string }[] = [];
  if (!own) return { children: [], truncated: false, received };
  const { rows, truncated, members } = listChain(facts.filter(fact => fact.root === own.root), own.node, ({ below }) => below(own.real.node, own.node, new Set([turn.turnId]), 0));
  for (const [id, all] of members) if (all[0]?.hidden === false) for (const execution of new Set(all.flatMap(fact => fact.row.source?.execution ?? []))) if (receipts.includes(execution)) received.push({ execution, id });
  return { children: rows, truncated, received };
}

/** The call of a turn this reader may read, in a piece of work it may see: where the turn stands in its work. */
function turnFact(facts: readonly Fact[], turn: { agentId: string; conversation: string; turnId: string }): Fact | undefined {
  return facts.find(fact => !fact.hidden && fact.root !== undefined && fact.root !== HIDDEN && fact.row.turnId === turn.turnId && fact.row.agentId === turn.agentId && (fact.row.conversation ?? "") === turn.conversation);
}
/** The piece of work a turn belongs to, for a reader who may read both. */
export const rootOfTurn = (facts: readonly Fact[], turn: { agentId: string; conversation: string; turnId: string }): string | undefined => turnFact(facts, turn)?.root;

/** What a row of `executionsOf` stands for, for the host to read more of: never sent to a page. */
export interface RowRecord { agentId: string; conversation: string; turns: string[]; job?: string }

/**
 * Every execution of one piece of work, from the top down, each under whoever asked for it: the same chain, parents and
 * reader as the tree (INV-3592). `records`: for each row this reader may read, where its calls are on record. `whole`: the
 * work's figures on the usage record, whether or not the list was cut short; the rows add up to them only when it was not.
 */
export function executionsOf(facts: readonly Fact[], root: string): { rows: Below[]; truncated: boolean; records: Map<string, RowRecord>; whole: { calls: number; tokens: number } } {
  const every = root === HIDDEN ? [] : facts.filter(fact => fact.root === root);
  const { rows, truncated, of } = listChain(every, undefined, ({ place, tops }) => { for (const id of tops) place(id, undefined, null, 0); });
  const records = new Map([...of].flatMap(([id, mine]): [string, RowRecord][] => {
    const first = mine[0];
    return first === undefined ? [] : [[id, { agentId: first.row.agentId, conversation: first.row.conversation ?? "", turns: [...new Set(mine.flatMap(fact => fact.row.turnId ?? []))],
      ...(first.role === "delegate" && first.row.source?.job !== undefined ? { job: first.row.source.job } : {}) }]];
  }));
  return { rows, truncated, records, whole: { calls: every.reduce((n, fact) => n + fact.calls, 0), tokens: every.reduce((n, fact) => n + tokensOf(fact.row), 0) } };
}

/** Who did a piece of work, each under whoever asked for it. The tops' `within` add up to the selection's total for the root. */
export function treeOf(facts: readonly Fact[], selection: Selection, root: string, priced: boolean): { nodes: TreeNode[]; totals: Figures; shared: SharedTurn[] } {
  // The shape comes from everything on record for the root; a filter takes away numbers, never the way up to the top.
  const every = root === HIDDEN ? [] : facts.filter(fact => fact.root === root), chosen = new Set(select(every, selection).filter(matches(selection.filters)));
  const { members, up } = chainOf(every);
  const under = (id: string): Fact[] => [...members.get(id)!.filter(fact => chosen.has(fact)), ...[...up].filter(([, parent]) => parent === id).flatMap(([child]) => under(child))];
  const nodes = [...members].map(([id, own]): TreeNode => {
    const first = own[0], counted = own.filter(fact => chosen.has(fact)), place = /^at:([^/]*)\/(.*)$/.exec(id), parent = up.get(id), role = first?.role ?? "main";
    return {
      id, ...(parent !== undefined ? { parent } : {}), role, agent: first?.agent ?? place?.[1] ?? HIDDEN,
      ...(id !== HIDDEN && place ? { conversation: place[2]! } : {}), ...(first?.row.engine && !first.hidden ? { engine: first.row.engine } : {}),
      own: figures(counted, priced), within: figures(under(id), priced),
      kinds: heaviest([...grouped(counted, fact => valueIn(fact, "kind"))].map(([value, of]) => ({ value, tokens: of.reduce((all, fact) => all + tokensOf(fact.row), 0) }))),
      ...(parent === undefined && role !== "main" ? { loose: true as const } : {}),
    };
  }).filter(node => node.within.calls + node.within.outside > 0);
  return { nodes: nodes.sort((a, b) => b.within.tokens - a.within.tokens), totals: figures([...chosen], priced), shared: root === HIDDEN ? [] : sharedTurns(facts, selection, root) };
}

/** The calls of one execution, latest first; rows compaction added up say how many calls they stand for. */
export function callsOf(facts: readonly Fact[], selection: Selection, root: string, node: string, priced: boolean) {
  const own = root === HIDDEN || node === HIDDEN ? [] : select(facts, selection).filter(matches(selection.filters)).filter(fact => fact.root === root && fact.node === node);
  own.sort((a, b) => b.at - a.at);
  return { total: own.length, totals: figures(own, priced), calls: own.slice(0, CALLS).map(({ row, at, calls, known, money }) => ({
    at, calls, summed: "calls" in row, kind: row.kind === "anomaly" ? "outside" : row.kind ?? "", provider: row.provider, model: row.model,
    ...(row.turnId !== undefined ? { turn: row.turnId } : {}), ...("round" in row ? { round: row.round } : {}), ...(row.source?.step ? { step: row.source.step } : {}),
    input: row.inputTokens + row.cacheReadTokens + row.cacheWriteTokens, output: row.outputTokens, tokens: tokensOf(row),
    ...(known.read ? { cacheRead: row.cacheReadTokens } : {}), ...(known.write ? { cacheWrite: row.cacheWriteTokens } : {}),
    ...(row.metering === "missing" || row.metering === "invalid" ? { uncounted: true } : {}),
    ...(priced ? { money: money ?? null } : {}),
  })) };
}
