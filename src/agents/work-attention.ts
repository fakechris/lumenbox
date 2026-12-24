/** Current user work outlives a physical turn. The host owns admission and peer relationships. */
import { WorkRecords } from "./work-records.ts";
import { afterCommit, inTransaction, onRollback, transaction } from "../host/control-store.ts";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { createHash } from "node:crypto";
import type { InboundMessage } from "./admitted-message.ts";
import type { AgentRegistry } from "./registry.ts";
import { adopt, closeDelegations, delegate, dropHolds, hold, noteJob, openDelegations, unfulfilled, type DelegatedJob, owedBy, release, settleDelegation, validDelegations, type Delegation } from "./delegations.ts";

export interface WorkStamp {
  id: string;
  owner: string;
  conversation: string;
  generation: number;
  epoch: number;
  isolated?: boolean;
  previous?: string;
  taskId?: string;
  /** The delegation this stamp was issued for: what a member stands on. Absent on the owner's. */
  delegation?: string;
  /** On the stamp of an ask: the delegation whoever asks is itself fulfilling. Written into the new delegation's record, and read from there afterwards. */
  parent?: string;
}
/** The delegation a stamp written down earlier names, when it is a stamp of this request: read from what was recorded, never looked for. */
export const delegationIn = (stamp: WorkStamp | undefined, id: string | undefined): string | undefined => stamp !== undefined && stamp.id === id ? stamp.delegation : undefined;
export function sameRequest(a: WorkStamp, b: WorkStamp): boolean {
  return a.id === b.id && a.owner === b.owner && a.conversation === b.conversation &&
    a.taskId === b.taskId && a.generation === b.generation && a.epoch === b.epoch;
}
export interface WorkReturning {
  work: WorkStamp;
  aside: boolean;
  settles: NonNullable<InboundMessage["settles"]>;
  /** The delegations this answers that something still running holds: said about them, settling none. */
  progress?: NonNullable<InboundMessage["progress"]>;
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
  jobs?: DelegatedJob[];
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
  /** PROTOTYPE (INV-3508). A persistence that finds one request by id loads only the open ones, and is given only what changed. */
  find?(id: string): CurrentWork | undefined;
  /** What a conversation is on and how far its generations have gone: facts of the conversation, not of what is in memory. */
  conversation?(owner: string, conversation: string): { focus?: string; generation: number } | undefined;
  saveFocus?(rows: readonly { owner: string; conversation: string; focus?: string; generation: number }[]): void;
  stop?(id: string): CancelledWork | undefined;
  stoppedInput?(messageId: string): boolean;
  unfinishedStops?(limit: number, after?: string): CancelledWork[];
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

/** A record read back as running, or waiting on something that lived only in memory, was interrupted. */
function afterRestart(row: CurrentWork): CurrentWork {
  const next = adopt(structuredClone(row)), dropped = dropHolds(next), at = new Date().toISOString();
  // A message asking for nothing back that was taken by a turn nobody named: that turn ended with the process and cannot be found
  // again, so what the message gave it ends too. One whose turn has a name waits for what becomes of that turn (`turnOver`, `unresumed`).
  for (const item of openDelegations(next)) if (item.awaited === false && item.reading && item.turn === undefined) settleDelegation(next, item.id, "interrupted", at);
  const interrupted = row.status !== "cancelled" && (row.status === "running" || dropped);
  return { ...next, ...(interrupted ? { status: "waiting" as const, reason: "execution interrupted", wait: "interrupted" as const } : {}) };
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
  private readonly roots = new WorkRecords<CurrentWork>(id => this.fetch(id));
  private readonly current = new Map<string, CurrentWork>();
  private readonly terminations = new Map<string, CancelledWork>();
  private readonly cancelledInputs = new Set<string>();
  private readonly setAside: RejectedWork[] = [];
  // PROTOTYPE (INV-3508): what a rollback puts back besides the requests themselves, and which stops the next save writes.
  private readonly focusWas = new Map<string, string | undefined>();
  private readonly stopWas = new Map<string, CancelledWork | undefined>();
  private readonly stopsToSave = new Set<string>();
  private inputsAdded: string[] = [];
  private hooked = false;
  private fetch(id: string): CurrentWork | undefined { const row = this.persistence?.find?.(id); return row && validRecord(row) ? adopt(row) : undefined; }
  // Which request a conversation is on is a fact of its own, kept by the store when it can keep it (INV-3508): read by the
  // conversation's key when first asked, never worked out from which requests happen to be in memory.
  private readonly focusToSave = new Set<string>();
  private readonly noStop = new Set<string>();
  /** The request a conversation is on, to read. Held here when it is a working copy; otherwise asked of the store each time. */
  private focusRow(key: string): CurrentWork | undefined {
    const was = this.current.get(key), held = was && (this.roots.peek(was.id) ?? was);    // the working copy, if it has been replaced since
    if (held || !this.persistence?.conversation) return held;
    const [owner, conversation] = JSON.parse(key) as [string, string], id = this.persistence.conversation(owner, conversation)?.focus;
    const row = id === undefined ? undefined : this.roots.read(id);
    if (row && this.roots.peek(row.id) === row) this.current.set(key, row);
    return row;
  }
  /** The request a conversation is on, to change. */
  private focusOf(key: string): CurrentWork | undefined {
    const row = this.focusRow(key), mine = row && (this.roots.get(row.id) ?? row);
    if (mine && this.current.get(key) !== mine) this.current.set(key, mine);
    return mine;
  }
  private setFocus(key: string, row: CurrentWork): void { if (!this.focusWas.has(key)) this.focusWas.set(key, this.focusRow(key)?.id); this.current.set(key, row); this.focusToSave.add(key); }
  /** A stop, found by the id of what it stopped: held, or asked of the store. */
  private stopOf(id: string): CancelledWork | undefined {
    let row = this.terminations.get(id);
    if (!row && this.persistence?.stop && !this.noStop.has(id)) {
      row = this.persistence.stop(id);
      if (!row) { if (this.noStop.size >= 256) this.noStop.clear(); this.noStop.add(id); return undefined; }
      // Read, not changed: held up to a limit, the ones read longest ago leaving first. One that is being saved stays.
      for (const old of this.terminations.keys()) { if (this.terminations.size < 64) break; if (!this.stopsToSave.has(old) && !this.stopWas.has(old)) this.terminations.delete(old); }
      this.terminations.set(id, row);
    }
    return row;
  }
  private stopped(id: string): boolean { return this.stopOf(id) !== undefined; }
  private inputStopped(id: string): boolean { return this.cancelledInputs.has(id) || !!this.persistence?.stoppedInput?.(id); }
  private setStop(row: CancelledWork): void {
    if (!this.stopWas.has(row.id)) this.stopWas.set(row.id, this.stopOf(row.id));
    this.terminations.set(row.id, row); this.stopsToSave.add(row.id);
    for (const id of row.sourceMessages ?? [row.id]) if (!this.cancelledInputs.has(id)) { this.cancelledInputs.add(id); this.inputsAdded.push(id); }
  }
  constructor(
    private readonly path?: string,
    private readonly epochOf: (agent: string, conversation: string) => number = () => 0,
    persistence?: RootPersistence,
    private readonly log: (line: string) => void = () => {},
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
    // Everything that may take a request to change it is one unit of work, whoever calls it and however it leaves: what it
    // took is let go when that unit ends, whether it saved, found nothing to do, or threw.
    const self = this as unknown as Record<string, (...args: unknown[]) => unknown>;
    for (const name of ["job", "taken", "requeued", "turnOver", "unresumed", "finished", "settled", "begin", "resumePlan", "existing", "kept", "link", "execution", "hold", "release", "capability", "told", "settle", "cleanup", "cancel"]) {
      const inner = self[name]!.bind(this);
      self[name] = (...args: unknown[]) => this.unit(() => inner(...args));
    }
  }
  private unit<T>(run: () => T): T {
    if (!this.persistence?.find) return run();
    if (!inTransaction()) return transaction(() => this.unit(run));
    if (!this.hooked) { this.hooked = true; afterCommit(() => { this.hooked = false; this.checkpoint(); }); onRollback(() => { this.hooked = false; this.restore(); }); }
    return run();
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
    this.setStop(row);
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
    for (const row of restored) { if (persistence.conversation) this.roots.set(row.id, adopt(structuredClone(row))); else this.project(row, false); }
    for (const row of loaded.cancellations) this.revoke(row);
    this.checkpoint();
  }
  epoch(agent: string, conversation: string): number {
    return this.epochOf(agent, conversation);
  }
  generation(agent: string, conversation: string): number {
    // Kept with the conversation when the store keeps conversations: it never goes back because a request left memory.
    if (this.persistence?.conversation)
      return Math.max(this.persistence.conversation(agent, conversation)?.generation ?? 0, this.focusRow(keyOf(agent, conversation))?.generation ?? 0);
    return Math.max(0, ...[...this.roots.values()].filter(row => row.owner === agent && row.conversation === conversation).map(row => row.generation));
  }
  project(state: CurrentWork, checkpoint = true, activate = true): void {
    // The one door into the projection: a record set aside at load cannot come back through a retried request.
    if (!validRecord(state)) throw new Error("This work record is invalid and was set aside; it cannot execute");
    const row = adopt(structuredClone(state));
    this.roots.set(row.id, row);
    const key = keyOf(row.owner, row.conversation),
      current = this.focusOf(key);
    if (!current || row.id === current.id || (activate && row.generation >= current.generation)) this.setFocus(key, row);
    if (checkpoint) this.checkpoint();
  }
  byId(id: string): CurrentWork | undefined {
    const work = this.roots.read(id);
    return work && structuredClone(work);
  }
  /** How much is held in memory, by kind: what a scale test reads. */
  resident(): { requests: number; conversations: number; stops: number; stoppedInputs: number } {
    return { requests: this.roots.size + this.roots.cached, conversations: this.current.size, stops: this.terminations.size, stoppedInputs: this.cancelledInputs.size };
  }
  all(): CurrentWork[] {
    return [...this.roots.values()].map(work => structuredClone(work));
  }
  get(agent: string, conversation: string): CurrentWork | undefined {
    const value = this.focusRow(keyOf(agent, conversation));
    return value && value.epoch === this.epochOf(agent, conversation) ? structuredClone(value) : undefined;
  }
  /**
   * Three separate questions about a request (INV-3482). Focus: is it what its conversation is on now. Identity: is it still
   * that request, neither ended, stopped nor replaced. Authority: may this participant act under it. Moving the focus takes
   * neither the identity of the request before it nor what it had asked for; nor does taking it up again, which only changes
   * its generation. What it asked for is a record of its own (delegations.ts), and that record is what a member stands on.
   */
  private request(stamp: WorkStamp, change = false): CurrentWork | undefined {
    const value = change ? this.roots.get(stamp.id) : this.roots.read(stamp.id);
    return value && !this.stopped(stamp.id) && !value.unresolved && value.status !== "answered" && value.status !== "cancelled" &&
      value.owner === stamp.owner && value.conversation === stamp.conversation && value.epoch === stamp.epoch &&
      stamp.generation <= value.generation && value.epoch === this.epochOf(stamp.owner, stamp.conversation) ? value : undefined;
  }
  private focused(value: CurrentWork): boolean {
    return this.focusRow(keyOf(value.owner, value.conversation))?.id === value.id;
  }
  /** The request at this generation with the focus: what anything new is started under. */
  private live(stamp: WorkStamp, change = false): CurrentWork | undefined {
    const value = this.request(stamp, change);
    return value && value.generation === stamp.generation && this.focused(value) ? value : undefined;
  }
  /** Set aside: still that request and waiting, while its conversation is on another one. */
  private aside(stamp: WorkStamp): CurrentWork | undefined {
    const value = this.request(stamp);
    return value && value.generation === stamp.generation && value.status === "waiting" && !this.focused(value) ? value : undefined;
  }
  /** Set by whoever keeps the messages: closes the asks, named by their ids, that are still waiting to be started. */
  retire?: (asks: readonly string[]) => void;
  /**
   * Whether `participant` may act under this request: three questions, answered apart. The work is still that work (`request`).
   * Its owner acts at its generation and with the focus. Anyone else stands on one delegation — the one their stamp names —
   * for as long as that one is open, wherever the focus is and whatever the generation has become. Having taken part gives
   * nothing: the list of who did is history (`member`), and another delegation to the same member is another delegation.
   */
  valid(stamp: WorkStamp, participant: string): boolean {
    const request = this.request(stamp);
    if (!request) return false;
    if (participant === request.owner) return request.generation === stamp.generation && this.focused(request);
    // One that asks for nothing back and was taken by a named turn stands while that turn runs here, and not between a restart and its resumption.
    return stamp.delegation !== undefined && openDelegations(request).some(item => item.id === stamp.delegation && item.to === participant && (item.awaited !== false || item.turn === undefined || this.turns.has(item.turn)));
  }
  /** The turns running in this process, by id: said by the bus when one opens and when it closes. Never written down — a new process has none until one is resumed. */
  private readonly turns = new Set<string>();
  /** A turn is open here. One that resumes an earlier turn runs for it as well. */
  turnOpen(id: string, resumes?: string): void { this.turns.add(id); if (resumes !== undefined) this.turns.add(resumes); }
  /**
   * A turn has closed: what it had taken that asked for nothing back ends as the turn did. Found by the turn's id on the request
   * it worked under, so a turn resumed after a restart — which was handed a note, not the message — ends them as well.
   */
  turnOver(id: string, resumes: string | undefined, request: string | undefined, why: "returned" | "failed" | "interrupted" | "again"): void {
    const ids = [id, ...(resumes !== undefined ? [resumes] : [])];
    for (const turn of ids) this.turns.delete(turn);
    const mine = request === undefined ? [] : openDelegations(this.roots.read(request) ?? {}).filter(item => item.awaited === false && item.turn !== undefined && ids.includes(item.turn));
    // To be tried again: nothing ends, and what it carried for the turn it resumes is found under that turn's id by the next try.
    if (mine.length === 0 || (why === "again" && (resumes === undefined || mine.every(item => item.turn === resumes)))) return;
    const value = this.roots.get(request!)!, at = new Date().toISOString();
    for (const item of openDelegations(value).filter(row => mine.some(one => one.id === row.id))) { if (why === "again") item.turn = resumes!; else settleDelegation(value, item.id, why, at); }
    this.save();
  }
  /**
   * After a restart, once the host has decided which interrupted turns go on: a delegation that asked for nothing back,
   * taken by a turn that is neither running nor going to be (`alive`), was interrupted with that turn. Returns how many.
   */
  unresumed(alive: (turn: string) => boolean): number {
    let ended = 0;
    for (const row of [...this.roots.values()]) {
      const mine = openDelegations(row).filter(item => item.awaited === false && item.turn !== undefined && !this.turns.has(item.turn) && !alive(item.turn));
      if (mine.length === 0) continue;
      const value = this.roots.get(row.id)!, at = new Date().toISOString();
      for (const item of mine) if (settleDelegation(value, item.id, "interrupted", at)) ended += 1;
    }
    if (ended > 0) this.save();
    return ended;
  }
  /**
   * A turn has taken this message: called by the inbox inside the commit that marks the message started, so the three are
   * one fact or none — the message is the turn's, the job outcome it carries has been taken by its member, the delegation it
   * is has a reader. Choosing a message for a turn writes nothing; a turn that never starts leaves all three as they were.
   */
  taken(message: InboundMessage, turn?: string): void {
    const resumed = message.resumeOf, stamp = message.work;
    let changed = false;
    // The turn that goes on for an interrupted one under a new id takes over what that one had taken.
    if (resumed?.workId !== undefined && turn !== undefined && turn !== resumed.id && openDelegations(this.roots.read(resumed.workId) ?? {}).some(item => item.turn === resumed.id)) {
      for (const item of openDelegations(this.roots.get(resumed.workId)!)) if (item.turn === resumed.id) { item.turn = turn; changed = true; }
    }
    if (stamp) {
      const said = { delegation: stamp.delegation, ...(turn !== undefined ? { turn } : {}) };
      if (message.jobBatch && this.roots.read(stamp.id)?.jobs?.length)
        for (const receipt of message.jobBatch.receipts) if (noteJob(this.roots.get(stamp.id)!, receipt.jobId, "taken", message.id, said)) changed = true;
      if (stamp.delegation === message.id && openDelegations(this.roots.read(stamp.id) ?? {}).some(item => item.id === message.id && item.awaited === false)) {
        const item = openDelegations(this.roots.get(stamp.id)!).find(row => row.id === message.id)!;
        if (!item.reading || item.turn !== turn) { item.reading = true; if (turn !== undefined) item.turn = turn; else delete item.turn; changed = true; }
      }
    }
    if (changed) this.save();
  }
  /** A turn that had taken this message was put back to start again: the message waits once more, and nothing has taken it. */
  requeued(message: InboundMessage): void {
    const stamp = message.work, root = stamp && this.roots.read(stamp.id);
    if (!stamp || !root) return;
    let changed = false;
    for (const receipt of message.jobBatch?.receipts ?? []) if (root.jobs?.some(job => job.id === receipt.jobId) && noteJob(this.roots.get(stamp.id)!, receipt.jobId, "requeued", message.id, { delegation: stamp.delegation })) changed = true;
    const item = stamp.delegation === message.id ? openDelegations(this.roots.get(stamp.id)!).find(row => row.id === message.id && row.awaited === false && row.reading) : undefined;
    if (item) { delete item.reading; delete item.turn; changed = true; }
    if (changed) this.save();
  }
  /**
   * Four things a participant may be allowed under a request, each asked on its own (INV-3508):
   *
   * | to                    | asked by            | what decides                                                                    |
   * | --------------------- | ------------------- | ------------------------------------------------------------------------------- |
   * | have a result kept    | `returning`         | it answers a delegation of this request, or goes to the owner from a member     |
   * | read a kept result    | `readOnly`/`valid`  | it was kept for this reader and its request was not stopped                     |
   * | act under the request | `valid`             | the owner at its generation with the focus; a member on the delegation named    |
   * | ask somebody new      | `link`              | may act, and the request has the focus                                          |
   *
   * A result that was kept is read whether or not its reader may still act: without that standing it is handed over as
   * information — nothing to run under, no tools, nothing settled or started by reading it (`readOnly`).
   */
  readOnly(message: InboundMessage, reader: string): boolean {
    return message.settles !== undefined && message.work !== undefined && !this.cancelledMessage(message) &&
      message.work.epoch === this.epochOf(message.work.owner, message.work.conversation) && !this.valid(message.work, reader);
  }
  /** Whether `participant` belongs to this request: who it is, not what it may do now (`valid`). */
  member(stamp: WorkStamp, participant: string): boolean {
    const value = this.request(stamp);
    return !!value && (value.owner === participant || value.peers.includes(participant));
  }
  /** Whether these asks were delegations of this request and each has had its answer. */
  returned(stamp: WorkStamp, asks: readonly string[]): boolean {
    const mine = (this.roots.read(stamp.id)?.delegations ?? []).filter(item => asks.includes(item.id));
    return mine.length > 0 && mine.every(item => item.settled?.why === "returned");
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
   * neither a new delegation nor a new wait. Writes nothing; `settled` does, once the message has been kept.
   */
  returning(stamp: WorkStamp, from: string, to: string, named: readonly string[] = []): WorkReturning | undefined {
    // What a member sends back under a stamp answers the delegation that stamp names, as well as the messages its turn read:
    // a turn opened by something else — its own job ending — still answers the ask it stands on.
    const value = this.request(stamp), owed = value ? owedBy(value, from, to, stamp.delegation !== undefined ? [...named, stamp.delegation] : named) : [];
    if (!value || (owed.length === 0 && !(to === value.owner && value.peers.includes(from)))) return undefined;
    // Whose a result is and what its reader may do with it are two things. `settles` says the first. The stamp says the second:
    // the owner's, or — for a member who asked in turn — the delegation that member was fulfilling when it asked, as written
    // down then. Never worked out from who the reader is, and never one of several: answers to asks made under different
    // delegations are told apart before this (`returnGroups`), and with no single one the reader reads and acts on nothing.
    const ups = new Set(owed.map(item => item.parent)), up = to === value.owner || ups.size !== 1 ? undefined : owed[0]!.parent;
    // Until its member has taken what came of everything a delegation started, what that member says is how far it has got.
    // Its answer is what it says after that: said by the record of each job (delegations.ts `jobs`), not by the words, and
    // not by nothing being seen to run — ended, kept for the member and taken by its turn are three facts.
    const held = unfulfilled(value), going = owed.filter(item => held.has(item.id)).map(item => item.id);
    return { work: { ...this.stamp(value), ...(up !== undefined ? { delegation: up } : {}) }, aside: !this.focused(value),
      settles: { request: value.id, delegations: owed.filter(item => !held.has(item.id)).map(item => item.id), why: "returned" },
      ...(going.length > 0 ? { progress: { request: value.id, delegations: going } } : {}) };
  }
  /** The asks one message answers, apart by the delegation each was made under: each lot goes back on its own, to stand on its own. */
  returnGroups(stamp: WorkStamp, from: string, to: string, named: readonly string[] = []): string[][] {
    const value = this.request(stamp);
    if (!value || to === value.owner) return [[...named]];
    const groups = new Map<string, string[]>();
    for (const item of owedBy(value, from, to, stamp.delegation !== undefined ? [...named, stamp.delegation] : named)) groups.set(item.parent ?? "", [...(groups.get(item.parent ?? "") ?? []), item.id]);
    return groups.size > 1 ? [...groups.values()] : [[...named]];
  }
  /**
   * A fact about a job a member's delegation started (delegations.ts `jobs`): it `ended`; what came of it was kept as message
   * `receipt`; the member's turn took that message (`taken`). Written wherever the request is by now, since a job outlives
   * the focus; nothing is written for a job no delegation started.
   */
  job(stamp: WorkStamp, id: string, fact: "ended" | "receipt" | "taken", value: string = new Date().toISOString()): void {
    if (!(this.roots.read(stamp.id)?.jobs ?? []).some(row => row.id === id)) return;
    if (noteJob(this.roots.get(stamp.id)!, id, fact, value, { delegation: stamp.delegation })) this.save();
  }
  /** The turn that read these has ended: a delegation among them that asked for nothing back ends with it. One that is owed an answer is not touched. */
  finished(stamp: WorkStamp, asks: readonly string[], why: "returned" | "failed" | "interrupted"): void {
    const root = this.roots.read(stamp.id), mine = openDelegations(root ?? {}).filter(item => item.awaited === false && asks.includes(item.id));
    if (mine.length === 0) return;
    const value = this.roots.get(stamp.id)!, at = new Date().toISOString();
    for (const item of mine) settleDelegation(value, item.id, why, at);
    this.save();
  }
  /**
   * The message `ref` that carries what became of these delegations has been kept: each is settled, once. Called after that
   * write, and again for each such message found at start, where a process that ended between the two writes left a debt
   * beside a result already kept. A delegation settled before stays as it was, so an old receipt pays nothing later.
   */
  settled(receipt: NonNullable<InboundMessage["settles"]>, ref: string): void {
    const root = this.roots.get(receipt.request), at = new Date().toISOString();
    const done = root ? receipt.delegations.filter(id => settleDelegation(root, id, receipt.why, at, ref)) : [];
    // A delegation that is settled is not waiting to be started any more, whatever its ask was doing: one unit.
    if (done.length > 0) transaction(() => { this.save(); this.retire?.(done); });
  }
  /** The request a late note from the host belongs to, when it was set aside and is still that request (see `returning`). */
  /** A request this member took part in, still that request, known only by its id: enough to say whose a note is, not to act (`forId`). */
  tookPart(id: string, member: string): boolean {
    const root = this.roots.read(id);
    return !!root && root.owner !== member && root.peers.includes(member) && !!this.request(this.stamp(root));
  }
  asideOf(related: WorkStamp | string, owner: string, conversation: string): WorkStamp | undefined {
    const root = this.roots.read(typeof related === "string" ? related : related.id);
    const value = root && root.owner === owner && root.conversation === conversation ? this.aside(typeof related === "string" ? this.stamp(root) : related) : undefined;
    return value && this.stamp(value);
  }
  canSendReceipt(stamp: WorkStamp, owner: string, conversation: string): boolean {
    const work = this.receiptRoot(stamp.id, owner, conversation);
    if (!work || !sameRequest(work, stamp)) return false;
    if (work.status === "answered") return true;
    const current = this.focusRow(keyOf(owner, conversation));
    return work.status === "waiting" && work.wait === "focus" && !!current && current.id !== work.id && current.epoch === work.epoch;
  }
  noticeWork(id: string, owner: string, conversation: string): WorkStamp | undefined {
    const work = this.receiptRoot(id, owner, conversation);
    return work && this.stamp(work);
  }
  private receiptRoot(id: string, owner: string, conversation: string): CurrentWork | undefined {
    const work = this.roots.read(id);
    if (work?.owner !== owner || work.conversation !== conversation || work.unresolved ||
      work.epoch !== this.epochOf(owner, conversation) || work.status === "cancelled" || this.stopped(id)) return;
    return work;
  }
  /** Only a drained human message can claim or amend foreground work. */
  begin(agent: string, conversation: string, messages: readonly InboundMessage[]): WorkStamp | undefined {
    const humans = messages.filter(personMessage),
      first = humans[0];
    if (first?.work) {
      if (!humans.every(message => message.work?.id === first.work!.id && this.admittedPerson(agent, conversation, message)))
        throw new Error("The admitted root is no longer executable");
      this.persistence?.started?.(humans.map(message => message.id));
      const admitted = this.roots.get(first.work.id)!,
        previous = this.focusOf(keyOf(agent, conversation));
      if (previous && previous.id !== admitted.id && !explicitContinuation(previous) && previous.status !== "answered" && previous.status !== "cancelled") {
        previous.status = "waiting";
        previous.wait = "focus";
        previous.reason = "Focus moved to another request";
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
      this.roots.set(next.id, next);
      this.setFocus(keyOf(agent, conversation), next);
      this.save();
      return this.stamp(next);
    }
    if (!first) {
      const related = messages.map(m => m.work).find(stamp => stamp && this.valid(stamp, agent));
      if (related?.owner === agent && related.conversation === conversation) this.settle(related, "running");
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
          id: first.id,
          owner: agent,
          conversation,
          generation: Math.max(previous?.generation ?? 0, this.generation(agent, conversation)) + 1,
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
    this.setFocus(keyOf(agent, conversation), next);
    this.roots.set(next.id, next);
    this.save();
    return this.stamp(next);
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
    if (!row || !sameRequest(row, stamp) || row.unresolved || this.stopped(row.id) ||
      row.status !== "waiting" || this.epochOf(row.owner, row.conversation) !== row.epoch) return false;
    const focused = this.get(row.owner, row.conversation);
    if (focused && focused.id !== row.id && focused.status !== "answered" && focused.status !== "cancelled") return false;
    const generation = focused?.id === row.id ? row.generation : this.generation(row.owner, row.conversation) + 1;
    this.project({ ...row, generation, wait: "plan", reason: "unfinished plan", onDrain: undefined }, false);
    this.save();
    return true;
  }
  /** A validated goal/resume already has a durable work identity; it is never replaced with a new UUID. */
  existing(agent: string, conversation: string, id: string, taskId?: string): WorkStamp {
    if (this.stopped(id)) throw new Error("This work was cancelled; start new work explicitly");
    const known = this.roots.get(id);
    if (known?.unresolved) throw new Error("Historical work linkage is unresolved; admit a new user request before executing it");
    if (known && known.owner === agent && !known.unresolved && known.epoch === this.epochOf(agent, known.conversation)) {
      if (taskId && known.taskId && taskId !== known.taskId) throw new Error("The work root belongs to another task");
      const focused = this.focusOf(keyOf(known.owner, known.conversation));
      // The work is the same work; the standing to act on it is not. Taken up after it was set aside or after it was
      // answered, it gets a new generation, and what was issued for the old one stays ended.
      if (!focused || focused.id !== known.id || known.status === "answered") {
        if (focused && focused.id !== known.id && focused.status !== "answered" && focused.status !== "cancelled") throw new Error("Another user work holds execution custody");
        // What had been asked of others ended when the request was answered. Taking it up again does not ask them again.
        if (known.status === "answered") { const open = new Set(openDelegations(known).map(item => item.to)); known.peers = known.peers.filter(id => open.has(id)); known.awaiting = known.awaiting.filter(id => open.has(id)); }
        known.generation = Math.max(focused?.generation ?? 0, this.generation(known.owner, known.conversation)) + 1;
        this.setFocus(keyOf(known.owner, known.conversation), known);
      }
      known.taskId ??= taskId;
      known.status = "running";
      known.wait = undefined;
      known.onDrain = undefined;
      known.reason = undefined;
      this.save();
      return this.stamp(known);
    }
    const previous = this.get(agent, conversation);
    if (previous?.id === id && previous.status !== "answered") {
      if (taskId) {
        previous.taskId = taskId;
        this.focusOf(keyOf(agent, conversation))!.taskId = taskId;
      }
      const stamp = this.stamp(previous);
      this.settle(stamp, "running");
      return stamp;
    }
    const next: CurrentWork = {
      id,
      owner: agent,
      conversation,
      generation: Math.max(previous?.generation ?? 0, this.generation(agent, conversation)) + 1,
      epoch: this.epochOf(agent, conversation),
      isolated: false,
      principal: previous?.principal,
      taskId,
      status: "running",
      messages: [],
      peers: [],
      awaiting: [],
    };
    this.setFocus(keyOf(agent, conversation), next);
    this.roots.set(next.id, next);
    this.save();
    return this.stamp(next);
  }
  /** A message kept in the inbox is what a delegation and its end are recorded from: one that asks a member is the delegation, one with `settles` ends those it names. Called once it is kept, and again for each found at start. */
  kept(message: InboundMessage, to: string): void {
    // A message a member may act on is a delegation, named by the message: one that asks for an answer, and one that asks for none (`awaited`).
    const work = message.settles ? undefined : message.work, asks = message.admissionKind === "peer-request" || (message.admissionKind === "peer-notice" && work?.delegation === message.id);
    const value = work && asks && to !== work.owner ? this.request(work, true) : undefined;
    if (message.settles) this.settled(message.settles, message.id);
    else if (value) { delegate(value, message.id, message.fromId, to, message.receivedAt, work!.parent, message.admissionKind === "peer-request"); this.save(); }
  }
  /** A sender cannot invent a root or acquire membership by writing it into its message. Asked directly, what it asks for is a delegation at once; the bus records it from the message, once kept (`kept`). */
  link(stamp: WorkStamp, from: string, to: string, expectsResult = true, id?: string): WorkStamp | undefined {
    const value = this.live(stamp, true);
    if (!value || !this.valid(stamp, from)) return undefined;
    if (!value.peers.includes(to) && to !== value.owner) value.peers.push(to);
    const made = expectsResult && to !== value.owner ? delegate(value, id, from, to, new Date().toISOString(), stamp.delegation) : undefined;
    this.save();
    return { ...this.stamp(value), ...(made ? { delegation: made.id } : {}) };
  }
  admittedPerson(agent: string, conversation: string, message: InboundMessage): boolean {
    if (!personMessage(message)) return false;
    if (!message.work) return !this.persistence;
    const work = this.roots.read(message.work.id);
    return (
      !!work &&
      !work.unresolved &&
      !this.stopped(work.id) &&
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
    if (this.readOnly(message, agent)) { const now = this.get(agent, conversation); return !now || now.status === "answered" || now.status === "cancelled" || now.id === message.work!.id; }
    if (
      (!message.informational || message.work?.delegation === message.id) && // a notice a member may act on stands on its own delegation, like an ask
      message.work &&
      (!this.valid(message.work, agent) || // what was asked while the request stood, and what answers it, were admitted when they were sent
        (!this.valid(message.work, message.fromId) && message.fromId !== "system" && !(message.fromId === "user" && message.synthetic) &&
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
      // A result was admitted when it was sent, on the delegation it settles: by now that one is settled, and its sender stands on nothing.
      (message.fromId === "system" || (message.fromId === "user" && message.synthetic) || message.settles?.request === message.work.id || this.valid(message.work, message.fromId)) &&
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
  awaitedResult(agent: string, conversation: string, message: InboundMessage): boolean {
    const work = message.work,
      current = this.get(agent, conversation);
    return (
      !!work && !!current && current.status === "running" && current.id === work.id && work.owner === agent &&
      work.conversation === conversation && message.fromId !== "user" && this.eligible(agent, conversation, message)
    );
  }
  /**
   * The stamp for something known by the request's id. The owner's needs nothing more. A member's names one delegation, and
   * that name is given (`delegation`), never looked for: which delegations a member happens to hold says nothing about which
   * one this came from — the one it came from may be settled and another open.
   */
  forId(agent: string, conversation: string, id: string, delegation?: string): WorkStamp | undefined {
    for (const work of [this.roots.read(id)].filter(row => row !== undefined)) {
      if (agent !== work.owner && delegation === undefined) return undefined;
      const stamp = { ...this.stamp(work), ...(agent !== work.owner ? { delegation } : {}) };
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
    const work = this.live(stamp, true);
    if (!work || !this.valid(stamp, agentId)) return;
    if (work.executions?.some(row => row.agentId === agentId && row.conversation === conversation)) return;
    work.executions = [...(work.executions ?? []), { agentId, conversation }];
    this.save();
  }
  returnTo(agent: string, conversation: string, id: string, delegation?: string): WorkReturn | undefined {
    const work = this.forId(agent, conversation, id, delegation);
    return work ? { work, conversation } : undefined;
  }
  hold(stamp: WorkStamp, id: string): void {
    const work = this.live(stamp, true);
    if (work && hold(work, id, stamp.delegation)) this.save();
  }
  release(stamp: WorkStamp, id: string): void {
    const work = this.request(stamp, true); // what held a request ends all the same, wherever the focus is (INV-3482)
    // The hold ends: the job is over. That its member knows what came of it is another fact, written when it is so (`job`).
    if (work && [release(work, id), noteJob(work, id, "ended", new Date().toISOString(), { delegation: stamp.delegation })].some(Boolean)) this.save();
  }
  capability(stamp: WorkStamp, participant: string, tool: string, available: boolean | "not-offered"): void {
    const work = this.live(stamp, true);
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
    const work = this.live(stamp, true);
    if (!work || !this.valid(stamp, participant)) return;
    work.told = [...(work.told ?? []), { at, text: text.slice(0, 200) }].slice(-TOLD_KEPT);
    this.save();
  }
  settle(stamp: WorkStamp, status: CurrentWork["status"], reason?: string, wait?: WorkWait, onDrain?: CurrentWork["onDrain"]): void {
    const value = this.live(stamp, true);
    if (!value) return;
    value.status = status;
    value.reason = reason;
    value.wait = status === "waiting" ? wait : undefined;
    // Losing contact with a dependency affects availability, not whether the request was answered.
    value.onDrain = value.wait === "dependency" || value.wait === "capability" ? onDrain ?? value.onDrain : undefined;
    if (status !== "answered") return this.save();
    // What it had asked of others ends with it, and so does every ask of it that nobody has started on: one unit.
    const asks = openDelegations(value).map(item => item.id);
    closeDelegations(value, "request-ended", new Date().toISOString());
    transaction(() => { this.save(); if (asks.length > 0) this.retire?.(asks); });
  }
  cancelled(id: string): CancelledWork | undefined {
    const value = this.stopOf(id);
    return value && structuredClone(value);
  }
  cancellations(): CancelledWork[] {
    return [...this.terminations.values()].map(row => structuredClone(row));
  }
  /** Stops with something still to clean up, a page at a time and in id order: read from the record, so a process that
   *  has just started, with nothing in memory, finds every one. */
  unfinished(limit = 50, after?: string): CancelledWork[] {
    if (this.persistence?.unfinishedStops) return this.persistence.unfinishedStops(limit, after);
    return this.cancellations().filter(row => row.resources.some(item => item.state !== "confirmed") && (after === undefined || row.id > after)).sort((a, b) => a.id < b.id ? -1 : 1).slice(0, limit);
  }
  cleanup(id: string, resources: StopResource[]): void {
    const row = this.stopOf(id);
    if (!row) throw new Error("No cancellation record");
    const merged = new Map(row.resources.map(item => [item.kind + ":" + item.id, item]));
    for (const item of resources)
      if (merged.get(item.kind + ":" + item.id)?.state !== "confirmed") merged.set(item.kind + ":" + item.id, item);
    const next = { ...row, resources: structuredClone([...merged.values()]) };
    this.setStop(next);
    this.save();
  }
  cancelledMessage(message: InboundMessage): boolean {
    const id = messageWorkId(message) ?? message.noticeOf;
    return (!!id && this.stopped(id)) || (personMessage(message) && this.inputStopped(message.id));
  }
  /** The durable revocation is committed before the caller interrupts any executor. */
  cancel(stamp: WorkStamp, by: string, reason: string, resources: StopResource[] = []): CancelledWork {
    const old = this.cancelled(stamp.id);
    if (old) return old;
    const current = this.roots.read(stamp.id);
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
    // The request and its stop change together and are saved together; a save that fails puts both back.
    const focused = this.focusRow(keyOf(stamp.owner, stamp.conversation))?.id === stamp.id;
    this.roots.set(stamp.id, stopped);
    if (focused) this.setFocus(keyOf(stamp.owner, stamp.conversation), stopped);
    this.setStop(ended);
    this.save();
    return structuredClone(ended);
  }
  private stamp(work: CurrentWork): WorkStamp {
    return {
      id: work.id,
      owner: work.owner,
      conversation: work.conversation,
      generation: work.generation,
      epoch: work.epoch,
      isolated: work.isolated,
      previous: work.previous,
      taskId: work.taskId,
    };
  }
  /** A commit point: what is held now is what the store holds. With a store that finds a request, a conversation's focus and
   *  a stop by their ids, what has ended leaves memory here — and comes back, the same, when it is asked for. */
  private checkpoint(): void {
    this.letGo();
    if (this.persistence?.stop) { this.terminations.clear(); this.cancelledInputs.clear(); }
    this.focusWas.clear(); this.stopWas.clear(); this.stopsToSave.clear(); this.focusToSave.clear(); this.noStop.clear(); this.inputsAdded = [];
  }
  /** What has ended and was only in memory because it was worked on or asked for leaves it, where the store can give it back. */
  private letGo(): void {
    const kept = !this.persistence?.find || !this.persistence.conversation;
    for (const row of this.roots.committed(() => kept)) { const key = keyOf(row.owner, row.conversation); if (this.current.get(key)?.id === row.id) this.current.delete(key); }
  }
  /** Not committed: the requests touched since the last commit, the focus and the stops are as they were. Nothing else is looked at. */
  private restore(): void {
    const keys = new Set(this.focusWas.keys());
    for (const row of this.roots.touched()) keys.add(keyOf(row.owner, row.conversation));
    const before = new Map([...keys].map(key => [key, this.focusWas.has(key) ? this.focusWas.get(key) : this.current.get(key)?.id]));
    this.roots.restore(row => adopt(row));
    for (const [key, id] of before) { const row = id === undefined ? undefined : this.roots.peek(id); if (row) this.current.set(key, row); else this.current.delete(key); }
    this.letGo();
    for (const [id, was] of this.stopWas) { if (was) this.terminations.set(id, was); else this.terminations.delete(id); }
    for (const id of this.inputsAdded) this.cancelledInputs.delete(id);
    this.focusWas.clear(); this.stopWas.clear(); this.stopsToSave.clear(); this.focusToSave.clear(); this.noStop.clear(); this.inputsAdded = [];
  }
  /** Writes the requests that changed since the last save, the stops that are new and the conversations whose focus moved,
   *  together. Inside a transaction the commit point is the transaction's: if it does not commit, everything touched is put back. */
  private save(): void {
    const stops = [...this.stopsToSave].map(id => this.terminations.get(id)!), records = this.roots.changed(stops.map(row => row.id)), inside = inTransaction();
    const focus = [...this.focusToSave].map(key => { const [owner, conversation] = JSON.parse(key) as [string, string], row = this.current.get(key); return { owner, conversation, focus: row?.id, generation: row?.generation ?? 0 }; });
    if (inside && !this.hooked) { this.hooked = true; afterCommit(() => { this.hooked = false; this.checkpoint(); }); onRollback(() => { this.hooked = false; this.restore(); }); }
    try {
      if (this.persistence) transaction(() => { this.persistence!.save(records, this.persistence!.find ? stops : [...this.terminations.values()]); this.persistence!.saveFocus?.(focus); });
      else if (this.path) {
        mkdirSync(dirname(this.path), { recursive: true });
        const temporary = this.path + ".tmp";
        writeFileSync(temporary, JSON.stringify({ schema: 1, records: [...this.roots.values()], cancellations: [...this.terminations.values()] }) + "\n", { mode: 0o600 });
        renameSync(temporary, this.path);
      }
      this.focusToSave.clear(); this.stopsToSave.clear();
      if (!inside) this.checkpoint();
    } catch (error) {
      if (!inside) this.restore();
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
