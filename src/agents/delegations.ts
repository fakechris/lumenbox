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
  /** The id of the message that asked; for a debt recorded before delegations had records, a name made from the request and the member. */
  id: string;
  request: string;
  from: string;
  to: string;
  /** When it was asked. Absent on a debt carried over from before: nobody recorded it. */
  at?: string;
  legacy?: true;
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
}

const VOLATILE = "volatile:";

export const openDelegations = (work: Pick<Owing, "delegations">): Delegation[] => (work.delegations ?? []).filter(item => item.settled === undefined);

/** Who the request still waits for, and what holds it: the list every older reader takes, derived from the records. */
export function awaitingOf(work: Pick<Owing, "delegations" | "holds">): string[] {
  return [...new Set(openDelegations(work).map(item => item.to)), ...(work.holds ?? []).map(id => VOLATILE + id)];
}

/**
 * A record as it is read in: from disk, or handed over whole. One written before delegations had records carries only the
 * names; each becomes a delegation from the owner, marked as carried over, so it is settled like any other. A record that
 * has delegations is believed, and its list is derived again. One that owes nothing is left exactly as it was written.
 */
export function adopt<T extends Owing>(work: T): T {
  const listed = work.awaiting ?? [], names = listed.filter(item => !item.startsWith(VOLATILE)), held = listed.filter(item => item.startsWith(VOLATILE));
  if (work.delegations === undefined && names.length > 0)
    work.delegations = names.map(to => ({ id: `${work.id}:${to}`, request: work.id, from: work.owner, to, legacy: true as const }));
  if (work.holds === undefined && held.length > 0) work.holds = held.map(item => item.slice(VOLATILE.length));
  work.awaiting = awaitingOf(work);
  return work;
}

/**
 * A new delegation, named by the message that asks. Asking again with the same message is the same delegation. A debt carried
 * over from before delegations had names, still open to the same member from the same asker, is this one: the message found
 * for it gives it the name it never had, instead of a second debt beside it. Only so does such a debt get a name to be
 * answered by; one whose message was already read before the upgrade stays owed until its request ends.
 */
export function delegate(work: Owing, id: string | undefined, from: string, to: string, at: string): Delegation {
  work.delegations ??= [];
  const all = work.delegations, known = id === undefined ? undefined : all.find(item => item.id === id);
  if (known) return known;
  const carried = id === undefined ? undefined : all.find(item => item.legacy && item.settled === undefined && item.from === from && item.to === to);
  if (carried && id !== undefined) { carried.id = id; delete carried.legacy; return carried; }
  const made: Delegation = { id: id ?? `${work.id}#${all.length + 1}`, request: work.id, from, to, at };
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
  const open = openDelegations(work).filter(item => item.to === member && (to === work.owner || item.from === to));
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

export function hold(work: Owing, id: string): boolean {
  work.holds ??= [];
  if (work.holds.includes(id)) return false;
  work.holds.push(id);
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

export function validDelegations(work: { id?: unknown; delegations?: unknown; holds?: unknown }): boolean {
  const { delegations, holds } = work;
  if (holds !== undefined && !(Array.isArray(holds) && holds.every(text))) return false;
  if (delegations === undefined) return true;
  return Array.isArray(delegations) && delegations.every((item: Partial<Delegation> | null) =>
    !!item && text(item.id) && item.request === work.id && text(item.from) && text(item.to) && (item.at === undefined || text(item.at)) &&
    (item.settled === undefined || (text(item.settled.at) && ENDS.includes(item.settled.why) && (item.settled.ref === undefined || text(item.settled.ref)))));
}
