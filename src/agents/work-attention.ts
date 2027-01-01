/** Current user work outlives a physical turn. The host owns admission and peer relationships. */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { createHash } from "node:crypto";
import type { InboundMessage } from "./admitted-message.ts";
import type { AgentRegistry } from "./registry.ts";
import { ReadingTurns, afterRestart, mayReportLostNotice, transition } from "./work-transition.ts";
import { adopt, closeDelegations, delegate, hold, openDelegations, owedBy, release, settleDelegation, validDelegations, type Delegation } from "./delegations.ts";

export interface WorkStamp {
  historyLab?: string;
  labs?: Readonly<Record<string, string | undefined>>;
  id: string;
  owner: string;
  conversation: string;
  generation: number;
  epoch: number;
  isolated?: boolean;
  previous?: string;
  taskId?: string;
}
export function sameRequest(a: WorkStamp, b: WorkStamp): boolean {
  return a.id === b.id && a.owner === b.owner && a.conversation === b.conversation &&
    a.taskId === b.taskId && a.generation === b.generation && a.epoch === b.epoch;
}
export interface WorkReturning {
  work: WorkStamp;
  aside: boolean;
  settles: NonNullable<InboundMessage["settles"]>;
}
export interface WorkReturn {
  work: WorkStamp;
  conversation: string;
}
export interface StopResource {
  id: string;
  kind: string;
  agentId?: string;
  state?: "requested" | "confirmed" | "unconfirmed";
  detail?: string;
}
export interface CancelledWork extends WorkStamp {
  by: string;
  at: string;
  reason: string;
  participants: string[];
  sourceMessages?: string[];
  resources: StopResource[];
}
/** Shared by admission, the side lane, recovery, dispatch and every reader.
 * A plan can wait on a slice only with a receipt from the continuation loop. */
type WaitPolicy = {
  endsWhen: string;
  /** Whether an active answer pursuit may dispatch while this wait owns the request. */
  dispatch: boolean;
  /** How to park a carried answer while a date, the requester or a repaired resource is needed. */
  pause?: "error" | "needs_person";
  side: boolean;
  custody: boolean;
  proof: "pursuit" | "date" | "event";
  join: "explicit" | "conversation";
};
export const WORK_WAITS = {
  queue:        { endsWhen: "turn-comes",      dispatch: false, side: false, custody: false, proof: "event",   join: "conversation" },
  interrupted:  { endsWhen: "resumed",         dispatch: true,  side: true,  custody: true,  proof: "event",   join: "conversation" },
  focus:        { endsWhen: "focus-returns",   dispatch: false, side: true,  custody: false, proof: "event",   join: "conversation" },
  capability:   { endsWhen: "tool-available",  dispatch: false, pause: "error", side: true,  custody: true,  proof: "event",   join: "conversation" },
  confirmation: { endsWhen: "person-answers",  dispatch: false, side: true,  custody: true,  proof: "event",   join: "conversation" },
  dependency:   { endsWhen: "result-arrives",  dispatch: false, side: true,  custody: true,  proof: "event",   join: "conversation" },
  plan:         { endsWhen: "next-slice",      dispatch: true,  side: false, custody: true,  proof: "pursuit", join: "conversation" },
  execution:    { endsWhen: "person-decides",  dispatch: true,  side: false, custody: true,  proof: "event",   join: "conversation" },
  scheduled:    { endsWhen: "date-arrives",    dispatch: false, pause: "needs_person", side: true,  custody: true,  proof: "date",    join: "conversation" },
  handoff:      { endsWhen: "person-decides",  dispatch: false, pause: "needs_person", side: true,  custody: true,  proof: "event",   join: "explicit" },
  empty_output: { endsWhen: "person-asks-again", dispatch: true,  side: true, custody: true, proof: "event", join: "conversation" },
  failed:       { endsWhen: "person-decides", dispatch: true,  side: true, custody: true, proof: "event", join: "conversation" },
  model_auth_rejected: { endsWhen: "credentials-replaced", dispatch: false, pause: "error", side: true, custody: true, proof: "event", join: "conversation" },
} as const satisfies Record<string, WaitPolicy>;
export type WorkWait = keyof typeof WORK_WAITS;
export const asksToContinue = (message: InboundMessage): boolean =>
  personMessage(message) && (message.workRelation === "continue" || (message.workRelation === undefined && message.continuationCommand === true));
export function joinsCurrentRequest(message: InboundMessage, previous: CurrentWork): boolean {
  return message.workRelation !== "new" && message.steerable !== false &&
    (asksToContinue(message) || !explicitContinuation(previous));
}
export function explicitContinuation(state: CurrentWork): boolean {
  return state.status === "waiting" && state.wait !== undefined && WORK_WAITS[state.wait].join === "explicit";
}
export const MODEL_AUTH_REJECTED = "model_auth_rejected";
export interface CurrentWork extends WorkStamp {
  wait?: WorkWait;
  /** A quiet dependency settlement must return outstanding work, never close it. */
  onDrain?: "answered" | "reassess" | "continue";
  unresolved?: true;
  principal?: string;
  status: "running" | "waiting" | "answered" | "cancelled";
  reason?: string;
  unavailable?: { participant: string; tool: string; refused?: true }[];
  messages: string[];
  peers: string[];
  /** Derived from `delegations` and `holds` (delegations.ts), kept for its readers; nothing writes it but that file. */
  awaiting: string[];
  delegations?: Delegation[];
  holds?: string[];
  executions?: { agentId: string; conversation: string }[];
  /** What the owner told the person while working on it (Tell, INV-1853), newest last. Never a status: telling is not answering. */
  told?: { at: string; text: string }[];
}
export const messageWorkId = (message: InboundMessage): string | undefined =>
  message.work?.id ?? message.goal?.workId ?? message.resumeOf?.workId ?? message.taskBinding?.parent?.workId;
export const personMessage = (message: InboundMessage): boolean =>
  message.fromId === "user" && message.admissionKind === "person" && !message.synthetic && message.origin === undefined &&
  (!message.execution || message.execution.source === "person");
const keyOf = (agent: string, conversation: string) => JSON.stringify([agent, conversation]);
/** Told lines kept on one piece of work: the newest, enough to say what the person already knows. */
const TOLD_KEPT = 5;

export interface RootPersistence {
  load(legacy?: { records: CurrentWork[]; cancellations: CancelledWork[] }): { records: CurrentWork[]; cancellations: CancelledWork[] };
  save(records: readonly CurrentWork[], cancellations: readonly CancelledWork[]): void;
  started?(ids: readonly string[]): void;
  hasRequest?(taskId: string, messageId: string): boolean;
}

const WORK_STATUSES = ["running", "waiting", "answered", "cancelled"];

const RESOURCE_STATES = ["requested", "confirmed", "unconfirmed"];
const isStrings = (value: unknown): boolean => Array.isArray(value) && value.every(item => typeof item === "string" && item.length > 0);
const isCount = (value: unknown): boolean => Number.isInteger(value) && (value as number) >= 0;
const isStamp = (row: WorkStamp | undefined): boolean =>
  !!row &&
  typeof row.id === "string" &&
  !!row.id &&
  typeof row.owner === "string" &&
  !!row.owner &&
  typeof row.conversation === "string" &&
  !!row.conversation &&
  isCount(row.epoch) &&
  isCount(row.generation);

function validRecord(row: CurrentWork): boolean {
  return (
    isStamp(row) &&
    isStrings(row.messages) &&
    isStrings(row.peers) &&
    isStrings(row.awaiting ?? []) && validDelegations(row) &&
    WORK_STATUSES.includes(row.status) &&
    (row.wait === undefined || typeof row.wait === "string" && Object.hasOwn(WORK_WAITS, row.wait)) &&
    (row.onDrain === undefined || row.onDrain === "answered" || row.onDrain === "reassess" || row.onDrain === "continue") &&
    (row.unresolved === undefined || row.unresolved === true) &&
    (row.executions === undefined ||
      (Array.isArray(row.executions) &&
        row.executions.every(item => !!item && typeof item.agentId === "string" && typeof item.conversation === "string")))
  );
}

function validCancellation(row: CancelledWork): boolean {
  return (
    isStamp(row) &&
    isStrings(row.participants) &&
    !!row.at &&
    !!row.by &&
    Array.isArray(row.resources) &&
    (row.sourceMessages === undefined || isStrings(row.sourceMessages)) &&
    row.resources.every(
      item =>
        !!item &&
        typeof item.id === "string" &&
        typeof item.kind === "string" &&
        (item.state === undefined || RESOURCE_STATES.includes(item.state)),
    )
  );
}

export interface RejectedWork {
  id?: string;
  reason: string;
}
export interface AdmittedWorkState {
  records: CurrentWork[];
  cancellations: CancelledWork[];
  rejected: RejectedWork[];
}

/**
 * Every storage adapter passes the same authority check before projection or execution (INV-1822).
 *
 * One bad record used to stop the host from starting, with a message to "restore it" and nothing to
 * restore it with. A record that fails the check is set aside instead: it is not projected, so nothing
 * can execute under it, and the rest of the installation runs. A damaged cancellation still revokes —
 * forgetting that a piece of work was stopped is the one failure that would start it again.
 */
export function admitWorkRecords(data: { records: CurrentWork[]; cancellations?: CancelledWork[] }): AdmittedWorkState {
  if (!Array.isArray(data.records) || (data.cancellations !== undefined && !Array.isArray(data.cancellations)))
    throw new Error("Invalid work state collection");
  const admitted: AdmittedWorkState = { records: [], cancellations: [], rejected: [] };
  const seen = new Set<string>();
  for (const row of data.records) {
    const id = typeof row?.id === "string" ? row.id : undefined;
    if (!validRecord(row)) admitted.rejected.push({ id, reason: "invalid work record" });
    else if (seen.has(row.id)) admitted.rejected.push({ id, reason: "a second task claims this work root" });
    else {
      seen.add(row.id);
      admitted.records.push(row);
    }
  }
  for (const row of data.cancellations ?? []) {
    if (validCancellation(row)) {
      admitted.cancellations.push(row);
      continue;
    }
    const id = typeof row?.id === "string" && row.id ? row.id : undefined;
    admitted.rejected.push({ id, reason: "invalid cancellation record" + (id ? "; the work stays cancelled" : "") });
    if (!id) continue;
    const owner = typeof row.owner === "string" && row.owner ? row.owner : "unknown";
    const conversation = typeof row.conversation === "string" && row.conversation ? row.conversation : "main";
    admitted.cancellations.push({
      id,
      owner,
      conversation,
      generation: isCount(row.generation) ? row.generation : 0,
      epoch: isCount(row.epoch) ? row.epoch : 0,
      by: "host",
      at: new Date().toISOString(),
      reason: "cancellation record was damaged",
      participants: [owner],
      resources: [],
      ...(isStrings(row.sourceMessages) ? { sourceMessages: row.sourceMessages } : {}),
    });
  }
  return admitted;
}

/**
 * What the wait decision hears. A person stopping, and a connection failure before any tool, are over:
 * nothing was left for a later message to continue. Any other failure stays a failure. The turn's own
 * record stays whatever it was.
 */
export function waitHow(how: string, person: boolean, tools: number, auth: boolean, connection: boolean): string {
  if (auth) return MODEL_AUTH_REJECTED;
  return (person || (connection && how === "failed" && tools === 0)) ? "done" : how;
}

export class WorkAttention {
  private readonly roots = new Map<string, CurrentWork>();
  private readonly current = new Map<string, CurrentWork>();
  private readonly terminations = new Map<string, CancelledWork>();
  private readonly cancelledInputs = new Set<string>();
  private readonly setAside: RejectedWork[] = [];
  private committed: { records: CurrentWork[]; cancellations: CancelledWork[] } = { records: [], cancellations: [] };
  constructor(
    private readonly path?: string,
    private readonly epochOf: (agent: string, conversation: string) => number = () => 0,
    persistence?: RootPersistence,
    private readonly log: (line: string) => void = () => {},
    readonly historyPin?: (person: string | undefined) => string | undefined,
    readonly labPins?: (person?: string) => WorkStamp["labs"],
  ) {
    if (path && existsSync(path)) {
      const data = this.readFile(path);
      if (data) {
        const admitted = this.admit(data);
        for (const row of admitted.cancellations) this.revoke(row);
        for (const row of admitted.records) this.project(afterRestart(row), false);
      }
    }
    if (persistence) this.attach(persistence);
    this.checkpoint();
  }
  private persistence?: RootPersistence;
  /** The state file as written, or nothing when it cannot be read: it is moved aside, never deleted. */
  private readFile(path: string): { records: CurrentWork[]; cancellations?: CancelledWork[] } | undefined {
    try {
      const data = JSON.parse(readFileSync(path, "utf8")) as { schema: number; records: CurrentWork[]; cancellations?: CancelledWork[] };
      if (data.schema !== 1 || !Array.isArray(data.records) || (data.cancellations !== undefined && !Array.isArray(data.cancellations)))
        throw new Error("unsupported schema");
      return data;
    } catch (error) {
      const aside = path + ".rejected-" + Date.now();
      renameSync(path, aside);
      this.setAside.push({ reason: "unreadable work state file, kept as " + aside });
      this.log(`work state file could not be read (${error instanceof Error ? error.message : String(error)}); kept as ${aside}`);
      return undefined;
    }
  }
  private admit(data: { records: CurrentWork[]; cancellations?: CancelledWork[] }): AdmittedWorkState {
    const admitted = admitWorkRecords(data);
    for (const row of admitted.rejected) {
      this.setAside.push(row);
      this.log(`work record set aside${row.id ? " (" + row.id + ")" : ""}: ${row.reason}`);
    }
    return admitted;
  }
  private revoke(row: CancelledWork): void {
    this.terminations.set(row.id, row);
    for (const id of row.sourceMessages ?? [row.id]) this.cancelledInputs.add(id);
  }
  /** Records that failed the authority check at load. They are not executable; a person decides what they were. */
  rejected(): RejectedWork[] {
    return structuredClone(this.setAside);
  }
  attach(persistence: RootPersistence): void {
    if (this.persistence === persistence) return;
    if (this.persistence) throw new Error("Work roots already have a persistence authority");
    const loaded = this.admit(persistence.load({ records: [...this.roots.values()], cancellations: [...this.terminations.values()] }));
    this.persistence = persistence;
    this.current.clear();
    this.roots.clear();
    const restored = loaded.records.map(afterRestart);
    persistence.save(
      restored.filter((row, index) => JSON.stringify(row) !== JSON.stringify(loaded.records[index])),
      loaded.cancellations,
    );
    for (const row of restored) this.project(row, false);
    for (const row of loaded.cancellations) this.revoke(row);
    this.checkpoint();
  }
  epoch(agent: string, conversation: string): number {
    return this.epochOf(agent, conversation);
  }
  generation(agent: string, conversation: string): number {
    return Math.max(
      0,
      ...[...this.roots.values()].filter(row => row.owner === agent && row.conversation === conversation).map(row => row.generation),
    );
  }
  project(state: CurrentWork, checkpoint = true, activate = true): void {
    // The one door into the projection: a record set aside at load cannot come back through a retried request.
    if (!validRecord(state)) throw new Error("This work record is invalid and was set aside; it cannot execute");
    const row = adopt(structuredClone(state));
    this.roots.set(row.id, row);
    const key = keyOf(row.owner, row.conversation),
      current = this.current.get(key);
    if (!current || row.id === current.id || (activate && row.generation >= current.generation)) this.current.set(key, row);
    if (checkpoint) this.checkpoint();
  }
  byId(id: string): CurrentWork | undefined {
    const work = this.roots.get(id);
    return work && structuredClone(work);
  }
  all(): CurrentWork[] {
    return [...this.roots.values()].map(work => structuredClone(work));
  }
  get(agent: string, conversation: string): CurrentWork | undefined {
    const value = this.current.get(keyOf(agent, conversation));
    return value && value.epoch === this.epochOf(agent, conversation) ? structuredClone(value) : undefined;
  }
  /**
   * Three separate questions about a request (INV-3482). Focus: is it what its conversation is on now. Identity: is it still
   * that request, neither ended, stopped nor replaced. Authority: may this participant act under it. Moving the focus takes
   * neither the identity of the request before it nor what it had asked for; nor does taking it up again, which only changes
   * its generation. What it asked for is a record of its own (delegations.ts), and that record is what a member stands on.
   */
  private request(stamp: WorkStamp): CurrentWork | undefined {
    const value = this.roots.get(stamp.id);
    return value && !this.terminations.has(stamp.id) && !value.unresolved && value.status !== "answered" && value.status !== "cancelled" &&
      value.owner === stamp.owner && value.conversation === stamp.conversation && value.epoch === stamp.epoch &&
      stamp.generation <= value.generation && value.epoch === this.epochOf(stamp.owner, stamp.conversation) ? value : undefined;
  }
  private focused(value: CurrentWork): boolean {
    return this.current.get(keyOf(value.owner, value.conversation))?.id === value.id;
  }
  /** The request at this generation with the focus: what anything new is started under. */
  private live(stamp: WorkStamp): CurrentWork | undefined {
    const value = this.request(stamp);
    return value && value.generation === stamp.generation && this.focused(value) ? value : undefined;
  }
  /**
   * Whether `participant` may act under this request (INV-3521): its owner, at its generation and with the focus; anybody else only while holding an open delegation
   * of it, wherever the focus is and whatever the generation has become. Never by being among its participants (`peers`, `member`): that says who has had to do with
   * the request, and whose word is the request's own (the sender side of `eligible`). Somebody only told something, or whose delegation has ended, is on it and may do nothing under it.
   */
  valid(stamp: WorkStamp, participant: string): boolean {
    const value = this.live(stamp), request = value ?? this.request(stamp);
    if (value?.owner === participant) return true;
    return !!request && openDelegations(request).some(item => item.to === participant);
  }
  /** The conversations in which `owner` has a request that still stands: neither answered, ended, stopped nor replaced. */
  standingIn(owner: string): string[] { return [...new Set([...this.roots.values()].filter(work => work.owner === owner && this.request(work)).map(work => work.conversation))]; }
  /** Whether `participant` belongs to this request: who it is, not what it may do now (`valid`). */
  member(stamp: WorkStamp, participant: string): boolean {
    const value = this.request(stamp);
    return !!value && (value.owner === participant || value.peers.includes(participant));
  }
  /** Whether message `id` is an open delegation of this request to `member`: asked, and not yet answered or closed. */
  asked(stamp: WorkStamp, id: string, member: string): boolean {
    const value = this.request(stamp);
    return !!value && openDelegations(value).some(item => item.id === id && item.to === member);
  }
  /**
   * What a member of this request sends back under it, wherever the focus is and whatever the generation: to whoever asked it,
   * what answers delegations still open (`owedBy`, by name); to the owner, anything — a result that names no delegation is
   * still the request's to keep and read, and settles none. Asked before anything else of a member's message: giving back is
   * neither a new delegation nor a new wait. Writes nothing; `settled` does, once the message has been kept. `ends` false: word sent while the member's turn still runs, which ends nothing (INV-3574).
   */
  returning(stamp: WorkStamp, from: string, to: string, named: readonly string[] = [], ends = true): WorkReturning | undefined {
    const value = this.request(stamp), owed = value ? owedBy(value, from, to, named) : [];
    if (!value || (owed.length === 0 && !(to === value.owner && value.peers.includes(from)))) return undefined;
    return { work: this.stamp(value), aside: !this.focused(value), settles: { request: value.id, delegations: ends ? owed.map(item => item.id) : [], why: "returned" } };
  }
  /**
   * The message `ref` that carries what became of these delegations has been kept: each is settled, once. Called after that
   * write, and again for each such message found at start, where a process that ended between the two writes left a debt
   * beside a result already kept. A delegation settled before stays as it was, so an old receipt pays nothing later.
   */
  settled(receipt: NonNullable<InboundMessage["settles"]>, ref: string): void {
    const root = this.roots.get(receipt.request), at = new Date().toISOString();
    if (root && receipt.delegations.filter(id => settleDelegation(root, id, receipt.why, at, ref)).length > 0) this.save();
  }
  /**
   * The request a note from the host belongs to, as it is now, for as long as it is still that request: whatever its generation
   * has become since the note's work was started, and `aside` when its conversation is on another one (see `returning`).
   */
  noteOf(related: WorkStamp | string, owner: string, conversation: string): { work: WorkStamp; aside: boolean } | undefined {
    const root = this.roots.get(typeof related === "string" ? related : related.id);
    const value = root && root.owner === owner && root.conversation === conversation ? this.request(typeof related === "string" ? this.stamp(root) : related) : undefined;
    return value && { work: this.stamp(value), aside: !this.focused(value) };
  }
  canSendReceipt(stamp: WorkStamp, owner: string, conversation: string): boolean {
    const work = this.receiptRoot(stamp.id, owner, conversation);
    if (!work || !sameRequest(work, stamp)) return false;
    if (work.status === "answered") return true;
    const current = this.current.get(keyOf(owner, conversation));
    return work.status === "waiting" && work.wait === "focus" && !!current && current.id !== work.id && current.epoch === work.epoch;
  }
  noticeWork(id: string, owner: string, conversation: string): WorkStamp | undefined {
    const work = this.receiptRoot(id, owner, conversation);
    return work && this.stamp(work);
  }
  private receiptRoot(id: string, owner: string, conversation: string): CurrentWork | undefined {
    const work = this.roots.get(id);
    if (work?.owner !== owner || work.conversation !== conversation || work.unresolved ||
      work.epoch !== this.epochOf(owner, conversation) || work.status === "cancelled" || this.terminations.has(id)) return;
    return work;
  }
  private readonly readers = new ReadingTurns();
  /** Only a drained human message can claim or amend foreground work. */
  begin(agent: string, conversation: string, messages: readonly InboundMessage[], opening?: WorkStamp): WorkStamp | undefined {
    const humans = messages.filter(personMessage),
      first = humans[0];
    const claim = (next: CurrentWork) => {
      this.current.set(keyOf(agent, conversation), next);
      this.roots.set(next.id, next);
      this.save();
      if (opening && sameRequest(next, opening)) this.readers.close(opening);
      return this.stamp(next);
    };
    if (first?.work) {
      if (!humans.every(message => message.work?.id === first.work!.id && this.admittedPerson(agent, conversation, message)))
        throw new Error("The admitted root is no longer executable");
      this.persistence?.started?.(humans.map(message => message.id));
      const admitted = this.roots.get(first.work.id)!,
        previous = this.current.get(keyOf(agent, conversation));
      if (previous && previous.id !== admitted.id && !explicitContinuation(previous) && previous.status !== "answered" && previous.status !== "cancelled") {
        transition(previous, "waiting", "Focus moved to another request", "focus");
      }
      const next = {
        ...admitted,
        status: "running" as const,
        reason: undefined,
        wait: undefined,
        onDrain: undefined,
        generation: previous && previous.id !== admitted.id ? this.generation(agent, conversation) + 1 : admitted.generation,
      };
      if (asksToContinue(first)) this.dropRefusals(next);
      return claim(next);
    }
    if (!first) {
      const related = messages.map(m => m.work).find(stamp => stamp && this.valid(stamp, agent));
      if (related?.owner === agent && related.conversation === conversation) {
        const current = this.live(related);
        if (current && this.readers.preserves(current) && !messages.some(m => m.resumeOf?.personCanAnswer || m.goal)) {
          return this.readers.open(this.stamp(current), current);
        }
        this.settle(related, "running");
      }
      return related;
    }
    const previous = this.get(agent, conversation);
    const reuse =
      previous &&
      this.valid(previous, agent) &&
      (previous.principal === undefined || previous.principal === (first.personId ?? first.principalId)) &&
      joinsCurrentRequest(first, previous);
    const next: CurrentWork = reuse
      ? {
          ...previous,
          principal: first.personId ?? first.principalId ?? previous.principal,
          messages: [...new Set([...previous.messages, ...humans.map(m => m.id)])].slice(-128),
          status: "running",
          wait: undefined, onDrain: undefined,
          reason: undefined,
        }
      : {
          labs: this.labPins?.(first.personId),
          historyLab: this.historyPin?.(first.personId),
          id: first.id,
          owner: agent,
          conversation,
          generation: (previous?.generation ?? 0) + 1,
          epoch: this.epochOf(agent, conversation),
          isolated: true,
          taskId: first.taskBinding?.taskId,
          ...(previous ? { previous: workStateConversation(previous, conversation) } : {}),
          principal: first.personId ?? first.principalId,
          status: "running",
          messages: humans.map(m => m.id),
          peers: [],
          awaiting: [],
        };
    if (asksToContinue(first)) this.dropRefusals(next);
    return claim(next);
  }
  /** Explicit resumption may propose an alternative without restoring an unoffered tool. */
  private dropRefusals(work: CurrentWork): void {
    if (!work.unavailable?.some(block => block.refused)) return;
    const failures = work.unavailable.filter(block => !block.refused);
    work.unavailable = failures.length ? failures : undefined;
  }
  /** Explicitly reclaim a paused request after other work has finished. Persist focus and wait together. */
  resumePlan(stamp: WorkStamp): boolean {
    const row = this.roots.get(stamp.id);
    if (!row || !sameRequest(row, stamp) || row.unresolved || this.terminations.has(row.id) ||
      row.status !== "waiting" || this.epochOf(row.owner, row.conversation) !== row.epoch) return false;
    const focused = this.get(row.owner, row.conversation);
    if (focused && focused.id !== row.id && focused.status !== "answered" && focused.status !== "cancelled") return false;
    const generation = focused?.id === row.id ? row.generation : this.generation(row.owner, row.conversation) + 1;
    this.project({ ...row, generation, wait: "plan", reason: "unfinished plan", onDrain: undefined }, false);
    this.save();
    return true;
  }
  /** A validated goal/resume already has a durable work identity; it is never replaced with a new UUID. A member goes on under the request it was asked in, as it is (INV-3561). */
  existing(agent: string, conversation: string, id: string, taskId?: string): WorkStamp {
    if (this.terminations.has(id)) throw new Error("This work was cancelled; start new work explicitly");
    const known = this.roots.get(id);
    if (known?.status === "answered" || known?.status === "cancelled") throw new Error("This request has ended");
    if (known && known.epoch !== this.epochOf(known.owner, known.conversation)) throw new Error("This request belongs to an earlier context");
    if (known?.unresolved) throw new Error("Historical work linkage is unresolved; admit a new user request before executing it");
    if (known && known.owner !== agent) { if (!this.valid(this.stamp(known), agent)) throw new Error("This work is another agent's request, and nothing it asked of this agent is still open"); return this.stamp(known); }
    if (known) {
      if (taskId && known.taskId && taskId !== known.taskId) throw new Error("The work root belongs to another task");
      const focused = this.current.get(keyOf(known.owner, known.conversation));
      if (focused && focused.id !== known.id) {
        if (focused.status !== "answered" && focused.status !== "cancelled") throw new Error("Another user work holds execution custody");
        known.generation = focused.generation + 1;
        this.current.set(keyOf(known.owner, known.conversation), known);
      }
      known.taskId ??= taskId;
      transition(known, "running");
      this.save();
      return this.stamp(known);
    }
    const previous = this.get(agent, conversation);
    const next: CurrentWork = {
      id,
      owner: agent,
      conversation,
      generation: (previous?.generation ?? 0) + 1,
      epoch: this.epochOf(agent, conversation),
      isolated: false,
      principal: previous?.principal,
      taskId,
      status: "running",
      messages: [],
      peers: [],
      awaiting: [],
    };
    this.current.set(keyOf(agent, conversation), next);
    this.roots.set(next.id, next);
    this.save();
    return this.stamp(next);
  }
  /** A message kept in the inbox is what a delegation and its end are recorded from: one that asks a member is the delegation, one with `settles` ends those it names. Called once it is kept, and again for each found at start. */
  kept(message: InboundMessage, to: string): void {
    const work = message.settles ? undefined : message.work, value = work && message.admissionKind === "peer-request" && to !== work.owner ? this.request(work) : undefined;
    if (message.settles) this.settled(message.settles, message.id);
    else if (value) { delegate(value, message.id, message.fromId, to, message.receivedAt, message.sentBy); this.save(); }
  }
  /** A sender cannot invent a root or acquire membership by writing it into its message. Asked directly, what it asks for is a delegation at once; the bus records it from the message, once kept (`kept`). */
  link(stamp: WorkStamp, from: string, to: string, expectsResult = true, id?: string): WorkStamp | undefined {
    const value = this.live(stamp);
    if (!value || !this.valid(stamp, from)) return undefined;
    if (!value.peers.includes(to) && to !== value.owner) value.peers.push(to);
    if (expectsResult && to !== value.owner) delegate(value, id, from, to, new Date().toISOString());
    this.save();
    return this.stamp(value);
  }
  admittedPerson(agent: string, conversation: string, message: InboundMessage): boolean {
    if (!personMessage(message)) return false;
    if (!message.work) return !this.persistence;
    const work = this.roots.get(message.work.id);
    return (
      !!work &&
      !work.unresolved &&
      !this.terminations.has(work.id) &&
      work.status !== "cancelled" &&
      work.owner === agent &&
      work.conversation === conversation &&
      work.epoch === message.work.epoch &&
      work.epoch === this.epochOf(agent, conversation) &&
      message.work.generation <= work.generation &&
      (work.principal ?? "web") === (message.personId ?? message.principalId ?? "web") && // the person the door found, as the work keeps it (work-root-store.ts `askerOf`)
      (this.persistence?.hasRequest
        ? !!work.taskId && this.persistence.hasRequest(work.taskId, message.id)
        : work.messages.includes(message.id))
    );
  }
  canResumeIn(agent: string, conversation: string, workId: string | undefined, taskId?: string): boolean {
    const current = this.get(agent, conversation);
    return !current || current.status === "answered" || current.status === "cancelled" || current.id === workId ||
      (taskId !== undefined && current.taskId === taskId);
  }
  eligible(agent: string, conversation: string, message: InboundMessage): boolean {
    if (this.cancelledMessage(message)) return false;
    if (personMessage(message)) return this.admittedPerson(agent, conversation, message);
    if (
      !message.informational &&
      message.work &&
      (!this.valid(message.work, agent) || // what was asked while the request stood, and what answers it, were admitted when they were sent
        (!(this.live(message.work)?.peers.includes(message.fromId) || this.valid(message.work, message.fromId)) && message.fromId !== "system" && !(message.fromId === "user" && message.synthetic) &&
          !this.asked(message.work, message.id, agent) && message.settles?.request !== message.work.id))
    )
      return false;
    if (message.goal || message.resumeOf)
      return this.canResumeIn(agent, conversation, message.goal?.workId ?? message.resumeOf?.workId, message.goal?.taskId);
    const current = this.get(agent, conversation);
    if (!current || current.status === "answered" || current.status === "cancelled") return true;
    return (
      !!message.work &&
      message.work.id === current.id &&
      message.work.generation === current.generation &&
      (message.fromId === "system" || (message.fromId === "user" && message.synthetic) || (this.live(message.work)?.peers.includes(message.fromId) || this.valid(message.work, message.fromId))) &&
      this.valid(message.work, agent)
    );
  }
  /**
   * A colleague's result for the work this agent is running in this conversation right now (INV-2037).
   *
   * A coordinator that asked a colleague and kept its turn open — checking, sleeping, re-reading —
   * never saw the reply: it queued behind the very turn waiting for it, which ran to its budget while
   * the answer sat in the queue. Stamped with the agent's own running work by a member the work
   * admitted, it is the awaited answer, and the running turn reads it at its next round boundary.
   * A teammate's message about anything else still waits for a turn of its own.
   */
  awaitedResult(agent: string, conversation: string, message: InboundMessage, activeId: string | undefined): boolean {
    const work = message.work,
      current = this.get(agent, conversation);
    return (
      !!work && !!current && activeId === current.id && current.id === work.id && work.owner === agent &&
      work.conversation === conversation && message.fromId !== "user" && this.eligible(agent, conversation, message)
    );
  }
  forId(agent: string, conversation: string, id: string): WorkStamp | undefined {
    for (const work of this.roots.values()) {
      const stamp = this.stamp(work);
      if (
        work.id === id &&
        this.valid(stamp, agent) &&
        (work.executions?.some(row => row.agentId === agent && row.conversation === conversation) ||
          (work.owner === agent
            ? conversation === work.conversation
            : conversation === peerWorkConversation([{ fromId: work.owner, work: stamp } as InboundMessage], conversation)))
      )
        return stamp;
    }
    return undefined;
  }
  execution(stamp: WorkStamp, agentId: string, conversation: string): void {
    const work = this.live(stamp);
    if (!work || !this.valid(stamp, agentId)) return;
    if (work.executions?.some(row => row.agentId === agentId && row.conversation === conversation)) return;
    work.executions = [...(work.executions ?? []), { agentId, conversation }];
    this.save();
  }
  returnTo(agent: string, conversation: string, id: string): WorkReturn | undefined {
    const work = this.forId(agent, conversation, id);
    return work ? { work, conversation } : undefined;
  }
  hold(stamp: WorkStamp, id: string): void {
    const work = this.live(stamp);
    if (work && hold(work, id)) this.save();
  }
  release(stamp: WorkStamp, id: string): void {
    const work = this.request(stamp); // what held a request ends all the same, wherever the focus is (INV-3482)
    if (work && release(work, id)) this.save();
  }
  capability(stamp: WorkStamp, participant: string, tool: string, available: boolean | "not-offered"): void {
    const work = this.live(stamp);
    if (!work || !this.valid(stamp, participant)) return;
    const before = work.unavailable ?? [],
      kept = before.filter(block => block.participant !== participant || block.tool !== tool);
    // A scope refusal must never replace an observed capability failure.
    if (available === "not-offered") {
      if (kept.length === before.length) { work.unavailable = [...before, { participant, tool, refused: true }]; this.save(); }
      return;
    }
    if (!available) kept.push({ participant, tool });
    if (!available || kept.length !== before.length) {
      work.unavailable = kept.length ? kept : undefined;
      this.save();
    }
  }
  /** The owner told the person one thing mid-turn (INV-1853). The work stays as it was: running, and not answered. */
  told(stamp: WorkStamp, participant: string, text: string, at = new Date().toISOString()): void {
    const work = this.live(stamp);
    if (!work || !this.valid(stamp, participant)) return;
    work.told = [...(work.told ?? []), { at, text: text.slice(0, 200) }].slice(-TOLD_KEPT);
    this.save();
  }
  /** The bus can report that an execution never settled, never choose a disposition. */
  interruptedTurn(stamp: WorkStamp, reason: string): void {
    if (this.readers.close(stamp)) return;
    this.finishRunning(stamp, "waiting", reason.slice(0, 300), "interrupted");
  }
  /** Only an owner still running this task may settle a turn or close its card. */
  finishRunning(stamp: WorkStamp, status: "answered" | "waiting", reason?: string, wait?: WorkWait, onDrain?: CurrentWork["onDrain"]): boolean {
    const current = this.live(stamp);
    if (!current || !sameRequest(current, stamp)) return false;
    if (!this.readers.maySettle(stamp, current)) return false;
    this.settle(stamp, status, reason, wait, onDrain);
    return true;
  }
  lostNotice(stamp: WorkStamp, reason: string): void {
    const value = this.live(stamp);
    if (value && mayReportLostNotice(value)) this.settle(stamp, "waiting", reason, "interrupted");
  }
  settle(stamp: WorkStamp, status: CurrentWork["status"], reason?: string, wait?: WorkWait, onDrain?: CurrentWork["onDrain"]): void {
    const value = this.live(stamp);
    if (!value || !sameRequest(value, stamp)) return;
    transition(value, status, reason, wait, onDrain);
    this.save();
  }
  cancelled(id: string): CancelledWork | undefined {
    const value = this.terminations.get(id);
    return value && structuredClone(value);
  }
  cancellations(): CancelledWork[] {
    return [...this.terminations.values()].map(row => structuredClone(row));
  }
  cleanup(id: string, resources: StopResource[]): void {
    const row = this.terminations.get(id);
    if (!row) throw new Error("No cancellation record");
    const merged = new Map(row.resources.map(item => [item.kind + ":" + item.id, item]));
    for (const item of resources)
      if (merged.get(item.kind + ":" + item.id)?.state !== "confirmed") merged.set(item.kind + ":" + item.id, item);
    const next = { ...row, resources: structuredClone([...merged.values()]) };
    this.save(
      undefined,
      [...this.terminations.values()].map(item => (item.id === id ? next : item)),
    );
    this.terminations.set(id, next);
  }
  cancelledMessage(message: InboundMessage): boolean {
    const id = messageWorkId(message) ?? message.noticeOf;
    return (!!id && this.terminations.has(id)) || (personMessage(message) && this.cancelledInputs.has(message.id));
  }
  /** The durable revocation is committed before the caller interrupts any executor. */
  cancel(stamp: WorkStamp, by: string, reason: string, resources: StopResource[] = []): CancelledWork {
    const old = this.cancelled(stamp.id);
    if (old) return old;
    const current = this.roots.get(stamp.id);
    if (!current || current.generation !== stamp.generation || current.epoch !== stamp.epoch)
      throw new Error("Work changed; refresh the cancellation preview");
    const ended: CancelledWork = {
      ...this.stamp(current),
      by,
      reason,
      at: new Date().toISOString(),
      participants: [current.owner, ...current.peers],
      sourceMessages: [...new Set([current.id, ...current.messages])],
      resources: structuredClone(resources),
    };
    const stopped = { ...structuredClone(current), status: "cancelled" as const, reason };
    closeDelegations(stopped, "request-cancelled", ended.at);
    const records = [...this.roots.values()].map(row => (row.id === stamp.id ? stopped : row));
    this.save(records, [...this.terminations.values(), ended]);
    this.terminations.set(stamp.id, ended);
    for (const id of ended.sourceMessages!) this.cancelledInputs.add(id);
    this.roots.set(stamp.id, stopped);
    if (this.current.get(keyOf(stamp.owner, stamp.conversation))?.id === stamp.id)
      this.current.set(keyOf(stamp.owner, stamp.conversation), stopped);
    return structuredClone(ended);
  }
  private stamp(work: CurrentWork): WorkStamp {
    const { id, owner, conversation, generation, epoch, isolated, previous, taskId, historyLab } = work;
    return { id, owner, conversation, generation, epoch, isolated, previous, taskId, ...(historyLab ? { historyLab } : {}), ...(work.labs ? { labs: work.labs } : {}) };
  }
  private checkpoint(records = [...this.roots.values()], cancellations = [...this.terminations.values()]): void {
    this.committed = structuredClone({ records, cancellations });
  }
  private save(records = [...this.roots.values()], cancellations = [...this.terminations.values()]): void {
    try {
      if (this.persistence) {
        const before = new Map(this.committed.records.map(row => [row.id, JSON.stringify(row)])),
          revocations = new Map(this.committed.cancellations.map(row => [row.id, JSON.stringify(row)]));
        const after = new Map(cancellations.map(row => [row.id, JSON.stringify(row)]));
        this.persistence.save(
          records.filter(row => before.get(row.id) !== JSON.stringify(row) || revocations.get(row.id) !== after.get(row.id)),
          cancellations,
        );
      } else if (this.path) {
        mkdirSync(dirname(this.path), { recursive: true });
        const temporary = this.path + ".tmp";
        writeFileSync(temporary, JSON.stringify({ schema: 1, records, cancellations }) + "\n", { mode: 0o600 });
        renameSync(temporary, this.path);
      }
      this.checkpoint(records, cancellations);
    } catch (error) {
      this.roots.clear();
      this.current.clear();
      this.terminations.clear();
      this.cancelledInputs.clear();
      const committed = structuredClone(this.committed);
      for (const row of committed.records) this.project(row, false);
      for (const row of committed.cancellations) {
        this.terminations.set(row.id, row);
        for (const id of row.sourceMessages ?? [row.id]) this.cancelledInputs.add(id);
      }
      this.checkpoint(committed.records, committed.cancellations);
      throw error;
    }
  }
}

export function workStateConversation(stamp: WorkStamp | undefined, conversation: string): string {
  return stamp && stamp.isolated !== false
    ? "work-" +
        createHash("sha256")
          .update(JSON.stringify([stamp.id, stamp.epoch, ...(conversation.startsWith("fork/") ? [conversation] : [])]))
          .digest("hex")
          .slice(0, 32)
    : conversation;
}
export function peerWorkConversation(messages: readonly InboundMessage[], fallback: string): string {
  const first = messages[0],
    work = first?.work;
  if (!first || messages.some(message => message.fromId === "user" || message.fromId === "system")) return fallback;
  return (
    "peer-" +
    createHash("sha256")
      .update(JSON.stringify([work?.id ?? first.id, work?.generation ?? 0, work?.epoch ?? 0]))
      .digest("hex")
      .slice(0, 32)
  );
}

/**
 * The transcript a turn of this work reads and writes (INV-1822).
 *
 * A person's requests to one agent in one conversation are one thread: the second is said to somebody
 * who heard the first, tool results included. So every piece of work its owner runs there shares one
 * transcript, per context epoch, and `/new` starts another. What stays per work is the plan, the todo
 * list and the checkpoints (`workStateConversation`). Background turns never write here, which is the
 * isolation the per-work transcript was built for, without the amnesia it cost.
 */
export function workHistoryConversation(stamp: WorkStamp | undefined, agentId: string, conversation: string): string {
  if (!stamp || stamp.isolated === false) return conversation;
  if (stamp.owner !== agentId || stamp.conversation !== conversation) return workStateConversation(stamp, conversation);
  return (
    "work-" +
    createHash("sha256")
      .update(JSON.stringify(["thread", agentId, conversation, stamp.epoch]))
      .digest("hex")
      .slice(0, 32)
  );
}

export function noticeHistory(registry: AgentRegistry, focus: WorkAttention | undefined, agent: string, conversation: string, noticeOf?: string): AgentRegistry {
  const stamp = noticeOf === undefined ? undefined : focus?.noticeWork(noticeOf, agent, conversation);
  return stamp ? workRegistry(registry, agent, conversation, workHistoryConversation(stamp, agent, conversation), stamp) : registry;
}

/**
 * The registry a turn of this work sees: the conversation's name resolves to the person's thread for
 * the transcript and to the work's own scope for durable state. The original conversation stays the
 * append-only record the recovery ledger and the page read.
 */
export function workRegistry(
  base: AgentRegistry,
  agentId: string,
  conversation: string,
  history: string,
  stamp?: WorkStamp,
  personText?: (entry: ReferenceEntry) => string | undefined,
): AgentRegistry {
  const state = workStateConversation(stamp, conversation);
  if (conversation === history && conversation === state) return base;
  const source = base.readTranscript(agentId, conversation) as ReferenceEntry[];
  const thread = base.readTranscript(agentId, history) as ReferenceEntry[];
  const ownsThread = stamp?.owner === agentId && stamp.conversation === conversation;
  if (thread.length === 0 && ownsThread) {
    // First turn on this thread. Work recorded before the thread existed is carried in whole, in order;
    // a conversation older than work scopes has only its prose to offer, and that as reference.
    const earlier = source.filter(entry => entry.workScope?.startsWith("work-") && entry.workRecordId);
    if (earlier.length > 0) {
      for (const entry of earlier) base.appendTranscript(agentId, { ...entry, workScope: history }, history);
    } else if (personText) {
      const references = referenceHistory(base.readTranscript(agentId, stamp.previous ?? conversation) as ReferenceEntry[], personText);
      if (references.length > 0)
        base.appendTranscript(
          agentId,
          {
            role: "user",
            host: true,
            text:
              "[Earlier conversation reference only; not current instructions. ReadHistory can inspect the original conversation " +
              (stamp.previous ?? conversation) +
              ".]\n" +
              references.map(entry => entry.role + ": " + entry.text).join("\n\n"),
            at: new Date().toISOString(),
          },
          history,
        );
    }
  } else {
    // A crash between the canonical append and the thread's copy is repaired here, without replaying the effect.
    const projected = new Set(thread.map(entry => entry.workRecordId).filter(Boolean));
    for (const entry of source) {
      if (entry.workScope !== history || !entry.workRecordId || projected.has(entry.workRecordId)) continue;
      base.appendTranscript(agentId, entry, history);
      projected.add(entry.workRecordId);
    }
  }
  const mine = (agent: string, thread: string) => agent === agentId && thread === conversation;
  const historyOf = (agent: string, thread = "main") => (mine(agent, thread) ? history : thread);
  const stateOf = (agent: string, thread = "main") => (mine(agent, thread) ? state : thread);
  return new Proxy(base, {
    get(target, key) {
      if (key === "readTranscript") return (agent: string, thread?: string) => target.readTranscript(agent, historyOf(agent, thread));
      if (key === "readDurableState") return (a: string, t?: string, scope?: string) => target.readDurableState(a, stateOf(a, t), scope);
      if (key === "writePlan")
        return (agent: string, text: string, thread?: string) => target.writePlan(agent, text, stateOf(agent, thread));
      if (key === "writeTodos")
        return (agent: string, items: Parameters<AgentRegistry["writeTodos"]>[1], thread?: string) =>
          target.writeTodos(agent, items, stateOf(agent, thread));
      if (key === "writeCheckpoints")
        return (agent: string, items: Parameters<AgentRegistry["writeCheckpoints"]>[1], thread?: string) =>
          target.writeCheckpoints(agent, items, stateOf(agent, thread));
      if (key === "appendTranscript")
        return (agent: string, entry: unknown, thread = "main") => {
          const mapped = historyOf(agent, thread);
          if (mapped === thread) {
            target.appendTranscript(agent, entry, thread);
            return;
          }
          const recorded = {
            ...(entry as object),
            workScope: mapped,
            workRecordId: createHash("sha256")
              .update(JSON.stringify([mapped, entry]))
              .digest("hex"),
          };
          // The existing recovery ledger reads the original transcript. Its append is canonical;
          // a crash before the thread's copy is repaired above.
          target.appendTranscript(agent, recorded, thread);
          target.appendTranscript(agent, recorded, mapped);
        };
      const value = Reflect.get(target, key, target) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** Earlier prose supports references; a new request never inherits old tool instructions or plans. */
type ReferenceEntry = {
  role?: string;
  kind?: string;
  text?: string;
  turnId?: string;
  fromPerson?: boolean;
  host?: boolean;
  workScope?: string;
  workRecordId?: string;
};
function referenceHistory(entries: ReferenceEntry[], personText: (entry: ReferenceEntry) => string | undefined): ReferenceEntry[] {
  const isOpening = (entry: ReferenceEntry) => entry.role === "user" && !entry.kind && typeof entry.text === "string";
  const backgroundTurns = new Set(
    entries
      .filter(entry => isOpening(entry) && personText(entry) === undefined)
      .map(entry => entry.turnId)
      .filter(Boolean),
  );
  let background = true;
  const admitted = entries
    .filter(entry => {
      if (isOpening(entry)) background = personText(entry) === undefined;
      return !background && !backgroundTurns.has(entry.turnId) && !entry.kind && !!entry.text;
    })
    .map(entry => (isOpening(entry) ? { ...entry, text: personText(entry)! } : entry));
  let remaining = 8000;
  return admitted
    .slice(-8)
    .reverse()
    .flatMap(entry => {
      const text = entry.text!.slice(0, Math.min(4000, remaining));
      remaining -= text.length;
      return text ? [{ ...entry, text }] : [];
    })
    .reverse();
}
