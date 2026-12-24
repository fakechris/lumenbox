/**
 * One delegation is one record (INV-3482).
 *
 * A request that asks a member for something is owed an answer. That debt used to be the member's name in a list on the
 * request (`awaiting`): no identity, no end of its own. So two requests asking the same member looked like a deadlock, a
 * replayed receipt cleared a later delegation to the same member, and a member's standing to finish what it was asked hung
 * on the request's focus and generation instead of on the delegation itself.
 *
 * Anything with a life of its own — that may finish later, must survive a restart and is settled on its own — has a stable
 * identity and a record of what became of it; lists, counts and summaries are derived from those records. Here:
 *
 * | what happens                                   | the delegation                                         |
 * | ---------------------------------------------- | ------------------------------------------------------ |
 * | the conversation moves to another request      | stands                                                 |
 * | the request is taken up again; its generation changes | stands                                          |
 * | its result has been kept (written to the inbox) | settled `returned`, with the message that carries it  |
 * | the member's turn failed, or was cut short     | settled `failed` / `interrupted`; whoever asked is told |
 * | its member asks someone else in turn           | stands; the new one is a delegation of its own         |
 * | the request is stopped, or ends                | closed `request-cancelled` / `request-ended`           |
 * | the same receipt again                         | nothing: a settled delegation stays as it was settled  |
 *
 * The id is the id of the message that asked, and every later question about the delegation is asked by that id: whose a
 * result is, whether two messages are the same answer, what a restart must redo, what a receipt settles. A delegation is
 * recorded once the message that asks has been kept, as its result is settled once the message that carries it has been:
 * a message found in the inbox at start records, or settles, its own again, so neither write can be lost between the two. An open
 * delegation gives its member what finishing it needs — to go on under the request and to give the result back — and nothing
 * else: no new member, no wider tools, and it ends with the request.
 *
 * `awaiting` is kept for its readers and is only ever derived here (`awaitingOf`); nothing else writes it.
 */

export type DelegationEnd = "returned" | "failed" | "interrupted" | "request-cancelled" | "request-ended";

export interface Delegation {
  /** The id of the message that asked. */
  id: string;
  request: string;
  from: string;
  to: string;
  /** When it was asked. Absent on one recorded at upgrade from a bare name: nobody had written it down. */
  at?: string;
  /** The delegation whoever asked was itself fulfilling, written down when this one is made: where its result goes back. Absent when the owner asked. */
  parent?: string;
  /** Set when a turn has taken the message of one that asks for nothing back, in the commit that marked the message started. */
  reading?: true;
  /** The turn that took it, when it has a name: its member acts on it while that turn runs, and a restart asks what became of that turn. */
  turn?: string;
  /** `false` on one that asks for nothing back: its member may act on it, whoever sent it is not kept waiting, and it ends when the turn that read it does. */
  awaited?: false;
  settled?: { at: string; why: DelegationEnd; /** The message that carries the result, or the note that there is none. */ ref?: string };
}

/** The part of a request's record this file owns. */
export interface Owing {
  id: string;
  owner: string;
  awaiting: string[];
  delegations?: Delegation[];
  /** Things that live only in this process and hold the request while they run (a background job): gone at a restart. */
  holds?: string[];
  /**
   * What a member's delegation started that reports back later — a background job — one record each, kept with the request
   * and so across a restart. Four facts, each written when it happens: it was started; it ended (`ended`); what came of it
   * was kept for the member (`receipt`, the message); the member's turn took that message (`taken`, by `turn`). Only the last
   * lets the member's next word be its answer. A job that has stopped running proves the computing is over, not that its member knows.
   */
  jobs?: DelegatedJob[];
  /** Facts that named a job and did not match its record — another delegation, another receipt. Kept to be read; they change nothing. */
  strays?: StrayFact[];
}
export interface DelegatedJob { id: string; delegation: string; ended?: string; receipt?: string; taken?: string; turn?: string }
export interface StrayFact { job: string; fact: string; value: string; delegation?: string; why: "delegation" | "receipt"; at: string }
/** Who says a fact about a job: the delegation whose stamp it came under and, for a taking, the turn. */
export interface JobSaid { delegation: string | undefined; turn?: string; at?: string }

const VOLATILE = "volatile:";

export const openDelegations = (work: Pick<Owing, "delegations">): Delegation[] => (work.delegations ?? []).filter(item => item.settled === undefined);

/** Who the request still waits for, and what holds it: the list every older reader takes, derived from the records. */
export function awaitingOf(work: Pick<Owing, "delegations" | "holds">): string[] {
  return [...new Set(openDelegations(work).filter(item => item.awaited !== false).map(item => item.to)), ...(work.holds ?? []).map(id => VOLATILE + id)];
}

/**
 * A record as it is read in: from disk, or handed over whole. One that has delegations is believed, and its list is derived
 * again; one that owes nothing is left exactly as it was written.
 *
 * Upgrade, once per record: one written before delegations had records carries only names, and a name is not an identity —
 * nothing that arrives later can be shown to answer it. Each is recorded as what it is, a delegation whose end was not
 * seen, closed as interrupted when it was read: never as returned, never sent again. The debt is released, so the request
 * goes back to its owner by the rule for any request that waits on nothing, and nothing asked afterwards is ever taken for it.
 */
export function adopt<T extends Owing>(work: T, at: string = new Date().toISOString()): T {
  const listed = work.awaiting ?? [], names = listed.filter(item => !item.startsWith(VOLATILE)), held = listed.filter(item => item.startsWith(VOLATILE));
  if (work.delegations === undefined && names.length > 0)
    work.delegations = names.map(to => ({ id: `${work.id}:${to}`, request: work.id, from: work.owner, to, settled: { at, why: "interrupted" as const } }));
  if (work.holds === undefined && held.length > 0) work.holds = held.map(item => item.slice(VOLATILE.length));
  work.awaiting = awaitingOf(work);
  return work;
}

/** A new delegation, named by the message that asks: always a record of its own. Asking again with the same message is the same delegation. */
export function delegate(work: Owing, id: string | undefined, from: string, to: string, at: string, parent?: string, awaited = true): Delegation {
  work.delegations ??= [];
  const all = work.delegations, known = id === undefined ? undefined : all.find(item => item.id === id);
  if (known) return known;
  const made: Delegation = { id: id ?? `${work.id}#${all.length + 1}`, request: work.id, from, to, at, ...(parent !== undefined && from !== work.owner ? { parent } : {}), ...(awaited ? {} : { awaited: false as const }) };
  all.push(made);
  work.awaiting = awaitingOf(work);
  return made;
}

/**
 * The open delegations `member` answers by sending to `to`: those it was given by `to`, or any it holds when `to` is the
 * request's owner, since what comes back to the owner comes back to the request. Which of them is said by name, never
 * guessed: the ones `named`, the messages the answering turn read. Names that are all settled already match nothing, so a
 * receipt is not paid twice, nor by a later delegation. Without a name that is a delegation of this request — a turn woken
 * by something else, a report from work started long before — nothing is settled, however few are open: one open delegation
 * is not thereby the one this answers. What the member says is still kept and read (`WorkAttention.returning`); a debt is
 * ended by its own answer, by its member's turn failing, or with its request.
 */
export function owedBy(work: Pick<Owing, "owner" | "delegations">, member: string, to: string, named: readonly string[] = []): Delegation[] {
  // One that asks for nothing back is not answered by a message: it ends with the turn that read it (`awaited`).
  const open = openDelegations(work).filter(item => item.awaited !== false && item.to === member && (to === work.owner || item.from === to));
  const known = named.filter(id => (work.delegations ?? []).some(item => item.id === id && item.to === member));
  return open.filter(item => known.includes(item.id));
}

/** Settles one delegation, once. Whether anything changed. */
export function settleDelegation(work: Owing, id: string, why: DelegationEnd, at: string, ref?: string): boolean {
  const item = (work.delegations ?? []).find(row => row.id === id);
  if (item === undefined || item.settled !== undefined) return false;
  item.settled = { at, why, ...(ref !== undefined ? { ref } : {}) };
  work.awaiting = awaitingOf(work);
  return true;
}

/** The request is over: what it still had out is closed with it. */
export function closeDelegations(work: Owing, why: "request-cancelled" | "request-ended", at: string): boolean {
  const open = openDelegations(work);
  for (const item of open) item.settled = { at, why };
  if (open.length > 0) work.awaiting = awaitingOf(work);
  return open.length > 0;
}

/** The delegations with something started under them whose outcome their member has not taken: what that member says meanwhile is how far it has got, not its answer. */
export const unfulfilled = (work: Pick<Owing, "jobs">): Set<string> => new Set((work.jobs ?? []).filter(job => job.taken === undefined).map(job => job.delegation));

/**
 * A fact about one job, said under one delegation, written once. It is believed only for the job that delegation started:
 * the request, the delegation and the job must all be the record's own, and a taking must be of the message kept as its
 * receipt. Anything else is kept as a stray and changes no delegation's state. Whether the record changed.
 */
export function noteJob(work: Owing, id: string, fact: "ended" | "receipt" | "taken" | "requeued", value: string, said: JobSaid): boolean {
  const job = (work.jobs ?? []).find(row => row.id === id);
  if (!job) return false;
  const why = job.delegation !== said.delegation ? "delegation" as const : fact === "taken" && value !== "gone" && job.receipt !== value ? "receipt" as const : undefined;
  if (why !== undefined) {
    const stray: StrayFact = { job: id, fact, value, ...(said.delegation !== undefined ? { delegation: said.delegation } : {}), why, at: said.at ?? new Date().toISOString() };
    if ((work.strays ?? []).some(row => row.job === id && row.fact === fact && row.value === value && row.delegation === stray.delegation)) return false;
    work.strays = [...(work.strays ?? []), stray].slice(-STRAYS_KEPT);
    return true;
  }
  // The turn that took it was put back to start again: the message is waiting once more, and so is the taking.
  if (fact === "requeued") { if (job.taken !== value) return false; delete job.taken; delete job.turn; return true; }
  if (job.taken !== undefined) return false;
  if (fact === "receipt") { if (job.receipt === value) return false; job.receipt = value; return true; }
  if (job[fact] !== undefined) return false;
  job[fact] = value;
  if (fact === "taken" && said.turn !== undefined) job.turn = said.turn;
  return true;
}
const STRAYS_KEPT = 20;

export function hold(work: Owing, id: string, delegation?: string): boolean {
  work.holds ??= [];
  if (work.holds.includes(id)) return false;
  work.holds.push(id);
  if (delegation !== undefined && !(work.jobs ?? []).some(job => job.id === id)) work.jobs = [...(work.jobs ?? []), { id, delegation }];
  work.awaiting = awaitingOf(work);
  return true;
}

export function release(work: Owing, id: string): boolean {
  if (!work.holds?.includes(id)) return false;
  work.holds = work.holds.filter(item => item !== id);
  work.awaiting = awaitingOf(work);
  return true;
}

/** At a restart what lived only in the process is gone. Whether anything was dropped. */
export function dropHolds(work: Owing): boolean {
  if (!work.holds?.length) return false;
  work.holds = [];
  work.awaiting = awaitingOf(work);
  return true;
}

const ENDS: readonly string[] = ["returned", "failed", "interrupted", "request-cancelled", "request-ended"];
const text = (value: unknown): boolean => typeof value === "string" && value.length > 0;

export function validDelegations(work: { id?: unknown; delegations?: unknown; holds?: unknown; jobs?: unknown }): boolean {
  const { delegations, holds } = work;
  if (work.jobs !== undefined && !(Array.isArray(work.jobs) && work.jobs.every((job: Partial<DelegatedJob> | null) => !!job && text(job.id) && text(job.delegation)))) return false;
  if (holds !== undefined && !(Array.isArray(holds) && holds.every(text))) return false;
  if (delegations === undefined) return true;
  return Array.isArray(delegations) && delegations.every((item: Partial<Delegation> | null) =>
    !!item && text(item.id) && item.request === work.id && text(item.from) && text(item.to) && (item.at === undefined || text(item.at)) && (item.parent === undefined || text(item.parent)) && (item.awaited === undefined || item.awaited === false) && (item.reading === undefined || item.reading === true) && (item.turn === undefined || text(item.turn)) &&
    (item.settled === undefined || (text(item.settled.at) && ENDS.includes(item.settled.why) && (item.settled.ref === undefined || text(item.settled.ref)))));
}
