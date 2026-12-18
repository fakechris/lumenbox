/**
 * Questions that expire (INV-526): an unanswered question stops being a stall.
 *
 * The failure it answers: a bot put five open questions to a person and waited four
 * weeks. Nothing in the system knew the questions were still open, so nothing could
 * act. Now every AskUser is watched: when its window passes without a reply in the
 * conversation that asked, the agent is woken with one of two cues — proceed on the
 * default it named, and say so; or, with no default, the person has moved on and the
 * question is skipped: decide, say which way, go on. Grok Bot expires its question
 * widgets the same way ("moved on without responding — treat it as skipped").
 *
 * A reply is the person who was asked speaking again (INV-533): tapping a card, typing
 * an answer, or giving a new instruction all count, and the watch clears itself without
 * being told. Somebody *else* in the room does not count — a group where a colleague
 * asks about lunch is not an answer about which account to bill, and the first version
 * read any message in the conversation as one. Where nobody was named — a question asked
 * from the page — any voice in that conversation is the voice that was asked.
 *
 * Pending questions outlive the process: a restart used to lose the question, its
 * default and its clock, which is the same silence the watch exists to end. The ledger
 * is the record, replayed on start.
 *
 * Every question ends once, through `settle` (INV-2849): the ledger gets its verdict and
 * `endings` tells whoever listens how it ended — answered, expired, or withdrawn with the
 * work or the agent it belonged to — by the question's id and conversation. The page and
 * a chat's table of asked questions follow that, instead of each working it out.
 */

import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { appendLine } from "./jsonl.ts";
import { Notifier } from "./notifier.ts";
import type { Withdrawal } from "./approval-ending.ts";
import type { WaitEnding } from "./person-waits.ts";
import { closeOf } from "./task-meaning.ts";
import type { Task, TaskStore } from "./tasks.ts";

/** A question ended. The ending's words are a wait's (person-waits.ts): a second question in its place is its asker taking it back. */
export interface QuestionEnded { question: WatchedQuestion; ending: WaitEnding }

export interface WatchedQuestion {
  /** Short and unique: what the ledger, the card and a late answer all name. */
  id: string; work?: import("../agents/work-attention.ts").WorkStamp;
  taskId?: string;
  agentId: string;
  agentName: string;
  conversation: string;
  question: string;
  options?: string[];
  turnId?: string;
  toolUseId?: string;
  /** What the agent said it would do without an answer. */
  fallback?: string;
  /** Which answer the agent leans to, in its words (INV-1651). */
  recommended?: string;
  /** Who was asked, when a person was: only their reply answers it. */
  asker?: string;
  /**
   * The person whose turn asked, by the id the turn ran for (INV-2329): the question waits on them
   * alone, wherever it was put. With neither this nor `asker` it is nobody's in particular, and
   * waits on whoever may enter the agent's sandbox.
   */
  forPerson?: string;
  askedAt: number;
  expiresAt: number;
}

/** Whom a question waits on (INV-2329): the identity a chat reached, else the person whose turn asked; undefined is nobody in particular. */
export const questionFor = (question: Pick<WatchedQuestion, "asker" | "forPerson">): string | undefined => question.asker ?? question.forPerson;

/**
 * Who spoke in these messages, by the principal each person's message ran for: what a transcript entry records as `by`
 * (INV-2340), so a question put to one person is answered by that person and not by somebody else in the sandbox. A wake
 * or the host's words name nobody; a person's message with no principal (the installation's own credential) is left out.
 * A person's words the host carried in its own voice — an answer written on a card (`wordOf`, INV-2387) — are that
 * person speaking, wherever they were written; `UNSIGNED` when nobody was signed in to write them.
 */
export function speakersOf(messages: readonly { fromId: string; synthetic?: boolean; principalId?: string; wordOf?: string }[]): { by?: readonly string[] } {
  const by = [...new Set(messages.flatMap(message => message.wordOf !== undefined ? [message.wordOf] : message.fromId === "user" && message.synthetic !== true && message.principalId !== undefined ? [message.principalId] : []))];
  return by.length > 0 ? { by } : {};
}

/** Who wrote on the page with nobody signed in (the installation's own credential), as the board records it. */
export const UNSIGNED = "web";

/**
 * Whether the conversation answered a question since it was asked, read off the transcript (INV-2340). Put to nobody in
 * particular: any person's words, as before. Put to the person whose turn asked it (`forPerson`): only words that person
 * spoke — an entry's `by`, compared after `resolve` (an identity to its principal). Words nobody signed in wrote (a
 * person's message with no `by`, as the installation's own credential or before `by` was; a card answered as `UNSIGNED`)
 * are `operator`'s: the sole Admin, as GET /api/me; with no sole Admin they could be anybody's and count. Somebody else
 * in the sandbox speaking does not answer it.
 */
export function spokeSince(
  entries: readonly { role?: string; kind?: string; text?: unknown; at?: string; fromPerson?: boolean; by?: readonly string[]; host?: boolean }[],
  question: Pick<WatchedQuestion, "askedAt" | "forPerson">,
  resolve: (id: string) => string,
  operator: string | undefined,
): boolean {
  const after = entries.filter(entry => entry.role === "user" && entry.kind === undefined && typeof entry.text === "string" && entry.at !== undefined && Date.parse(entry.at) > question.askedAt);
  if (question.forPerson === undefined) return after.length > 0;
  const asked = resolve(question.forPerson), unsigned = operator === undefined || resolve(operator) === asked;
  return after.some(entry => {
    if (entry.by !== undefined) return entry.by.some(id => (id === UNSIGNED ? unsigned : resolve(id) === asked));
    return entry.fromPerson === true && entry.host !== true && unsigned;
  });
}

export type Expiry =
  | { question: WatchedQuestion; verdict: "answered" }
  | { question: WatchedQuestion; verdict: "superseded" }
  | { question: WatchedQuestion; verdict: "default"; cue: string; toChat: string }
  | { question: WatchedQuestion; verdict: "skipped"; cue: string; toChat: string };

/** The default window, when the agent names none. Long enough for a working day, short enough that a week does not pass. */
export const QUESTION_TTL_MS = 4 * 3_600_000;
export const QUESTION_TTL_MAX_MS = 7 * 86_400_000;
export const QUESTION_TTL_MIN_MS = 5 * 60_000;

export const QUESTION_EXPIRED_CUE = "[question expired]";

export class QuestionWatch {
  private readonly pending = new Map<string, WatchedQuestion>();
  private readonly closed = new Map<string, WatchedQuestion[]>();
  /** Questions the person answered, by id, until the next sweep settles them. */
  private readonly answered = new Set<string>();
  private counter = 0;
  /** Every question's ending, told once each. A listener's failure reaches nobody else. */
  readonly endings = new Notifier<QuestionEnded>(error => this.onLine?.(`a listener failed: ${error instanceof Error ? error.message : String(error)}`));

  /**
   * `path` is the ledger: every ask and every settlement, appended, replayed on start.
   * Without it the watch is memory only — which is what the tests want and what a
   * restart must not be.
   */
  constructor(private readonly path?: string, private readonly onLine?: (line: string) => void) {
    if (path !== undefined) this.restore(path);
  }

  private keyOf(agentId: string, conversation: string): string {
    return `${agentId}/${conversation}`;
  }

  private nextId(now: number): string {
    this.counter += 1;
    return `q${now.toString(36)}${this.counter.toString(36)}`;
  }

  /**
   * Watches a question. A second question in the same conversation supersedes the first
   * rather than deleting it: the earlier one is settled as `superseded` and said so in
   * the ledger, because a question that vanished without a verdict is exactly the hole
   * this file exists to close.
   */
  ask(input: {
    work?: import("../agents/work-attention.ts").WorkStamp;
    taskId?: string;
    agentId: string;
    agentName: string;
    conversation: string;
    question: string;
    options?: string[];
    turnId?: string;
    toolUseId?: string;
    fallback?: string;
    recommended?: string;
    asker?: string;
    forPerson?: string;
    ttlMs?: number;
    now?: number;
  }): { question: WatchedQuestion; superseded?: WatchedQuestion } {
    const now = input.now ?? Date.now();
    const ttl = Math.min(QUESTION_TTL_MAX_MS, Math.max(QUESTION_TTL_MIN_MS, input.ttlMs ?? QUESTION_TTL_MS));
    const key = this.keyOf(input.agentId, input.conversation);
    const superseded = this.pending.get(key);
    if (superseded !== undefined) {
      this.pending.delete(key);
      this.settle(superseded, { how: "withdrawn", why: "asker-withdrew", by: `agent:${input.agentId}`, reason: "asked again" }, now, { verdict: "superseded" });
    }
    const watched: WatchedQuestion = {
      id: this.nextId(now), ...(input.work ? {work:input.work} : {}),
      ...(input.taskId !== undefined ? { taskId: input.taskId } : {}),
      agentId: input.agentId,
      agentName: input.agentName,
      conversation: input.conversation,
      question: input.question,
      ...(input.options !== undefined ? { options: [...input.options] } : {}),
      ...(input.turnId !== undefined ? { turnId: input.turnId } : {}),
      ...(input.toolUseId !== undefined ? { toolUseId: input.toolUseId } : {}),
      ...(input.fallback !== undefined ? { fallback: input.fallback } : {}), ...(input.recommended !== undefined ? { recommended: input.recommended } : {}),
      ...(input.asker !== undefined ? { asker: input.asker } : {}), ...(input.forPerson !== undefined ? { forPerson: input.forPerson } : {}),
      askedAt: now,
      expiresAt: now + ttl,
    };
    this.pending.set(key, watched);
    this.append({ kind: "asked", at: new Date(now).toISOString(), ...watched });
    return { question: watched, ...(superseded !== undefined ? { superseded } : {}) };
  }

  /**
   * Who the door actually reached, learned after the ask (the card is addressed by the
   * same call that returns the identity). Until it is set, the question is nobody's in
   * particular and the transcript rule applies.
   */
  setAsker(id: string, asker: string): void {
    for (const [key, question] of this.pending) {
      if (question.id !== id) continue;
      this.pending.set(key, { ...question, asker });
      this.append({ kind: "asked", at: new Date(question.askedAt).toISOString(), ...question, asker });
      return;
    }
  }

  /** The questions still waiting: one its person has answered is not, though the sweep settles it later (INV-2214). */
  list(now = Date.now()): WatchedQuestion[] {
    return [...this.pending.values()].filter(question => question.expiresAt > now && !this.answered.has(question.id)).map(question => ({ ...question }));
  }
  /** Whether this question still waits for an answer: what a chat asks before taking a card's press as one. */
  waits(id: string, now = Date.now()): boolean {
    return [...this.pending.values()].some(question => question.id === id && question.expiresAt > now && !this.answered.has(id));
  }
  cancelWork(workId: string): void {
    this.withdraw(question => question.work?.id === workId, "work-cancelled", "work-control", "work cancelled");
  }
  /** An ended request retires its waits, unless its turn only delivered a reply. */
  followTasks(tasks: Pick<TaskStore, "list" | "onChange"> | undefined): void {
    if (!tasks) return;
    const end = (task: Task) => {
      if (task.status !== "dropped" && (task.status !== "done" || closeOf(task) === "delivery")) return;
      this.withdraw(question => {
        const bound = question.taskId ?? question.work?.taskId;
        return bound !== undefined ? bound === task.id : question.work !== undefined && question.work.id === task.workRoot?.state.id;
      }, "work-closed", "host");
    };
    tasks.onChange(end);
    if (this.pending.size) tasks.list().forEach(end);
  }

  closedIn(agentId: string, conversation: string): readonly WatchedQuestion[] {
    return this.closed.get(this.keyOf(agentId, conversation)) ?? [];
  }

  private rememberClosed(question: WatchedQuestion): void {
    const key = this.keyOf(question.agentId, question.conversation), prior = this.closed.get(key);
    if (prior) prior.push(question);
    else this.closed.set(key, [question]);
  }
  /** The agent was removed: its questions are nobody's to answer (INV-2849). They used to be settled as answered. */
  agentRemoved(agentId: string, by: string): void {
    this.withdraw(question => question.agentId === agentId, "agent-removed", by);
  }
  private withdraw(owned: (question: WatchedQuestion) => boolean, why: Withdrawal | "work-closed", by: string, reason?: string): void {
    for (const [key, question] of this.pending) {
      if (!owned(question)) continue;
      this.pending.delete(key);
      const already = this.answered.delete(question.id);
      // One the person had answered ended then; this only clears it.
      if (!already) this.settle(question, { how: "withdrawn", why, by, ...(reason !== undefined ? { reason } : {}) }, Date.now(), { verdict: "withdrawn" });
    }
  }

  /** The one exit: the verdict goes on the ledger, and the ending is told. */
  private settle(question: WatchedQuestion, ending: WaitEnding, now: number, line: Record<string, unknown>): void {
    this.append({ kind: "settled", id: question.id, at: new Date(now).toISOString(), ...line, ...(ending.how === "withdrawn" ? { why: ending.why, ...(ending.reason !== undefined ? { reason: ending.reason } : {}) } : {}) });
    if (ending.how === "withdrawn" && ending.why === "work-closed") this.rememberClosed(question);
    this.endings.notify({ question: { ...question }, ending });
  }

  /**
   * The person who was asked has spoken (INV-533). Called from the door a reply comes
   * through, with the identity it came from; questions put to somebody else in the same
   * room are untouched.
   */
  noteReply(agentId: string, identity: string | undefined, questionId: string, conversation: string, now = Date.now()): WatchedQuestion[] {
    const hit: WatchedQuestion[] = [];
    for (const question of this.pending.values()) {
      if (question.agentId !== agentId || questionFor(question) !== identity || question.id !== questionId || question.conversation !== conversation || question.expiresAt <= now) continue;
      if (this.answered.has(question.id)) continue;
      // Persist acceptance now: a restart before the periodic sweep must not apply the
      // fallback after the person's answer was already admitted.
      this.answered.add(question.id);
      this.settle(question, { how: "answered", by: identity ?? UNSIGNED }, now, { verdict: "answered" });
      hit.push({ ...question });
    }
    return hit;
  }

  /**
   * A person's message just reached the conversation (INV-2398): a question it answers is answered now, by the transcript's
   * own rule (`spokeSince`), not when the next sweep reads the transcript, up to a minute later, with the question still in
   * "needs you" meanwhile. One put to somebody at a door waits for their bound reply, as in the sweep.
   */
  noteSaid(agentId: string, conversation: string, by: string | undefined, resolve: (id: string) => string, operator: string | undefined, now = Date.now()): void {
    const said = [{ role: "user", text: "", at: new Date(now).toISOString(), fromPerson: true, ...(by !== undefined ? { by: [by] } : {}) }];
    for (const question of this.pending.values()) {
      if (question.agentId !== agentId || question.conversation !== conversation || question.asker !== undefined || this.answered.has(question.id)) continue;
      if (question.expiresAt <= now || !spokeSince(said, question, resolve, operator)) continue;
      this.answered.add(question.id);
      this.settle(question, { how: "answered", by: by ?? UNSIGNED }, now, { verdict: "answered" });
    }
  }

  /**
   * Settles what is due. `answeredSince(question)` says whether the conversation moved on —
   * the caller reads it off the transcript, by anyone for a question put to nobody, by its
   * `forPerson` for one put to the person whose turn asked — and it is not consulted for a
   * question a door put to somebody (`asker`). Everything settled is removed from the watch.
   */
  sweep(answeredSince: (question: WatchedQuestion) => boolean, now = Date.now()): Expiry[] {
    const out: Expiry[] = [];
    for (const [key, question] of this.pending) {
      // Put to somebody at a door: only their bound answer. Otherwise the conversation says, and for a question put to the
      // person whose turn asked it only their own words count (`answeredSince` reads who spoke, INV-2340).
      const replied = question.asker !== undefined ? this.answered.has(question.id) : this.answered.has(question.id) || answeredSince(question);
      if (replied) {
        this.pending.delete(key);
        // Told when the answer was taken (noteReply, noteSaid); here only when the transcript is what says so.
        if (this.answered.delete(question.id)) this.append({ kind: "settled", id: question.id, at: new Date(now).toISOString(), verdict: "answered" });
        else this.settle(question, { how: "answered", by: question.forPerson ?? UNSIGNED }, now, { verdict: "answered" });
        out.push({ question, verdict: "answered" });
        continue;
      }
      if (question.expiresAt > now) continue;
      this.pending.delete(key);
      const waited = describeWait(question.expiresAt - question.askedAt);
      const verdict = question.fallback !== undefined ? "default" : "skipped";
      this.settle(question, { how: "expired", by: "host" }, now, { verdict, agentId: question.agentId, conversation: question.conversation, question: question.question, ...(question.fallback !== undefined ? { fallback: question.fallback } : {}) });
      if (question.fallback !== undefined) {
        out.push({
          question,
          verdict: "default",
          cue:
            `${QUESTION_EXPIRED_CUE} No answer in ${waited} to your question "${question.question}". ` +
            `Proceed on the default you named — ${question.fallback} — and say in one line that you went with it. Do not ask again.`,
          toChat: `${question.agentName}: no answer to "${question.question}" in ${waited} — going with the default: ${question.fallback}`,
        });
      } else {
        out.push({
          question,
          verdict: "skipped",
          cue:
            `${QUESTION_EXPIRED_CUE} No answer in ${waited} to your question "${question.question}". ` +
            "The person has moved on; treat it as skipped: decide it yourself, say plainly which way you went and why, and go on. Do not ask again.",
          toChat: `${question.agentName}: no answer to "${question.question}" in ${waited} — deciding without one and saying which way.`,
        });
      }
    }
    return out;
  }

  private append(line: Record<string, unknown>): void {
    const text = JSON.stringify(line);
    this.onLine?.(text);
    if (this.path === undefined) return;
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      appendLine(this.path, text);
    } catch {
      // A question the ledger could not record is still a question being watched; the
      // one thing that must not happen is losing it because the disk was busy.
    }
  }

  /** Replays the ledger: every ask without a settlement is still pending (INV-533). */
  private restore(path: string): void {
    let raw: string;
    try {
      raw = readFileSync(path, "utf8");
    } catch {
      return;
    }
    const asked = new Map<string, WatchedQuestion>();
    const settled = new Set<string>();
    for (const line of raw.split("\n")) {
      if (line.trim() === "") continue;
      let entry: Record<string, unknown>;
      try {
        entry = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      // Lines from before the ledger recorded asks are settlements, and say nothing
      // about anything still open.
      if (entry.kind === "asked" && typeof entry.id === "string") {
        const { kind: _kind, at: _at, ...question } = entry;
        asked.set(entry.id, question as unknown as WatchedQuestion);
      }
      else if (typeof entry.id === "string") {
        settled.add(entry.id);
        const question = asked.get(entry.id);
        if (question && entry.why === "work-closed") this.rememberClosed(question);
      }
    }
    for (const [id, question] of asked) {
      if (settled.has(id)) continue;
      this.pending.set(this.keyOf(question.agentId, question.conversation), question);
    }
  }
}

function describeWait(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 90) return `${minutes} minutes`;
  const hours = Math.round(minutes / 60);
  if (hours < 36) return `${hours} hours`;
  return `${Math.round(hours / 24)} days`;
}
