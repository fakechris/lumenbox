/**
 * What a person said on work that waited on them, and that the member hears it (INV-1923).
 *
 * A member asks on its task: it parks the task with a request, or delivers a result for a look. The
 * person answers on the same task — a button on the card, a reply typed under it, "send back" with a
 * reason. Two things follow from that one write, and this file is their home.
 *
 * It reaches the member. On 2026-11-19 a result sent back from the page with a reason moved the task
 * to "doing" and started nothing: measured against the orchestrator with a scripted model, zero model
 * calls followed. The reason sat on the board and the member was never told its work was its own
 * again. So a person's word on a waiting task is delivered to the assignee, in the conversation the
 * work belongs to, and starts its turn (`watchPersonWord`).
 *
 * And it is the record. Once answered, the card is not left standing with a second message under it:
 * it is one line saying what was decided, by whom and when (`receiptOf`), read from the task's history
 * wherever the answer was given. Work nobody answered that the host ended has its line too.
 *
 * A word is what a person writes: not the assignee, not another agent, not the host keeping its books.
 * It grants nothing — the policy gate asks for what it holds on its own card.
 */
import { clipKeepingFiles } from "../channels/drop-files.ts";
import { BOOKKEEPERS } from "./review-settle.ts";
import { askOf, splitAsk } from "./person-ask.ts";
import type { Task, TaskChange, TaskStore } from "./tasks.ts";
import { personMessage } from "../agents/work-attention.ts";
import type { InboundMessage } from "../agents/bus.ts";

/** How a wait ended: the result accepted, sent back, the request answered, the work dropped, or ended by the host with nobody's word. */
export const RECEIPT_KINDS = ["accepted", "returned", "answered", "dropped", "closed", "lapsed"] as const;
export type ReceiptKind = (typeof RECEIPT_KINDS)[number];

/** One settled wait: what was asked, how it ended, who ended it, when, what they said, and whether they said it in the conversation (INV-2384). */
export interface Receipt { what: ReceiptKind; title: string; by: string; at: string; text?: string; heard?: true }

/** Where the member last put the work in front of the person: its newest move to blocked or to review. */
function askedAt(task: Pick<Task, "history" | "assigneeId">): number {
  return task.history.findLastIndex(change => change.by === task.assigneeId && (change.status === "blocked" || change.status === "review"));
}

/** A change read as an answer to a wait, or undefined when it is not one. */
function answerIn(change: TaskChange, waited: string | undefined, task: Pick<Task, "assigneeId">, isAgent: (id: string) => boolean): ReceiptKind | undefined {
  if (change.closed !== undefined) return change.closed === "lapsed" ? "lapsed" : "closed";
  if (change.origin !== undefined && change.origin !== "person") return undefined;
  if (change.by === task.assigneeId || BOOKKEEPERS.has(change.by) || isAgent(change.by) || change.putOff) return undefined; // put off: not an answer
  if (change.status === "done") return "accepted";
  if (change.status === "dropped") return "dropped";
  if ((change.status === "doing" || change.status === "open") && waited === "review") return "returned";
  return change.status === undefined && (change.note ?? "").trim() !== "" ? "answered" : undefined;
}

/**
 * The line a settled card collapses to, or undefined while the work still waits unanswered or never
 * waited. It is about the newest wait only: a member that asks again has a card again, and the old
 * line gives way to it. The newest answer wins, so "answered, then sent back" reads as sent back.
 */
export function receiptOf(task: Pick<Task, "history" | "assigneeId" | "title">, isAgent: (id: string) => boolean = () => false): Receipt | undefined {
  return settlement(task, isAgent)?.receipt;
}

/**
 * Whether the work is in front of a person with no answer yet: the member moved it to blocked or to review, and nobody
 * has settled that since. The next move is theirs, so a date coming is theirs to hear, not the member's (INV-2652).
 */
export function awaitsPerson(task: Pick<Task, "history" | "assigneeId" | "title">, isAgent: (id: string) => boolean = () => false): boolean {
  return askedAt(task) >= 0 && settlement(task, isAgent) === undefined;
}

/** The receipt and which change it was read from. */
function settlement(task: Pick<Task, "history" | "assigneeId" | "title">, isAgent: (id: string) => boolean): { receipt: Receipt; index: number } | undefined {
  const newest = settlementsOf(task, isAgent).at(-1);
  return newest !== undefined && newest.index > askedAt(task) ? newest : undefined;
}

/**
 * Every answer to every wait in the task's history, oldest first, each with the change it was read from and whether the wait was
 * for a result (`review`) or for words (`blocked`). The card's line (`receiptOf`) is the newest of these when it answers the
 * newest wait; `/api/v1/inbox/receipts` lists them all (INV-2707), so a person reads the same answer on the Mac and the phone.
 */
export function settlementsOf(task: Pick<Task, "history" | "assigneeId" | "title">, isAgent: (id: string) => boolean = () => false): { receipt: Receipt; index: number; waited: "blocked" | "review" }[] {
  const found: { receipt: Receipt; index: number; waited: "blocked" | "review" }[] = [];
  let asked: TaskChange | undefined;
  task.history.forEach((change, index) => {
    if (change.by === task.assigneeId && (change.status === "blocked" || change.status === "review")) { asked = change; return; }
    const what = asked === undefined ? undefined : answerIn(change, asked.status, task, isAgent);
    if (asked === undefined || what === undefined) return;
    const said = what === "closed" || what === "lapsed" ? "" : (change.note ?? "").trim(), title = splitAsk(asked.note).ask?.title ?? task.title;
    const receipt: Receipt = { what, title, by: change.by, at: change.at, ...(said !== "" ? { text: clipKeepingFiles(said, 600) } : {}), ...(change.heard ? { heard: true as const } : {}) };
    found.push({ receipt, index, waited: asked.status === "review" ? "review" : "blocked" });
  });
  return found;
}

/** How the member is told a person's words on its work: the line before them and the line after, as personWordLine writes them. */
const SAID_AROUND = {
  answered: [", which waits on them:\n", "\nCarry on from their answer. "],
  returned: [" and sent it back to you, saying:\n", "\nIt is yours again: do what they say and deliver it again. "],
} as const;

/** What the member is told, in the host's voice: which work, what the person decided, and their words as they wrote them. */
export function personWordLine(task: Pick<Task, "id" | "title">, receipt: Receipt): string {
  const work = `${task.id} "${task.title}"`, read = `(Tasks read ${task.id})`;
  if (receipt.what !== "returned") return `[The person answered on ${work}${SAID_AROUND.answered[0]}${receipt.text ?? ""}${SAID_AROUND.answered[1]}${read}]`;
  if (receipt.text === undefined) return `[The person looked at ${work} and sent it back to you without saying why. Ask them what to change if the result does not tell you. ${read}]`;
  return `[The person looked at ${work}${SAID_AROUND.returned[0]}${receipt.text}${SAID_AROUND.returned[1]}${read}]`;
}

/** A person's words on a piece of work, read back out of what the member was told (personWordLine). */
export interface PersonWordSaid { what: "answered" | "returned"; task: string; title: string; text: string }

const literal = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const SAID_PATTERN = new RegExp(([["answered", "\\[The person answered on "], ["returned", "\\[The person looked at "]] as const)
  .map(([what, lead]) => `${lead}(?<${what}Task>\\S+) "(?<${what}Title>[^\\n]*)"${literal(SAID_AROUND[what][0])}(?<${what}Text>[\\s\\S]*?)${literal(SAID_AROUND[what][1])}\\(Tasks read \\k<${what}Task>\\)\\]`)
  .join("|"), "g");

/**
 * The person's words a host notice carried to the member, in order (INV-2379). The words were said to the agent through
 * a card, not typed in the conversation, and the conversation is where a person looks for what they said: the transcript
 * shows them as theirs, where they were heard. A notice batched with others quotes each line after the first with "> ".
 */
export function personWordsIn(text: string): PersonWordSaid[] {
  const plain = text.replace(/^> ?/gm, ""), found: PersonWordSaid[] = [];
  for (const match of plain.matchAll(SAID_PATTERN)) {
    const groups = match.groups ?? {}, what = groups.answeredTask !== undefined ? "answered" : "returned";
    found.push({ what, task: groups[`${what}Task`]!, title: groups[`${what}Title`]!, text: groups[`${what}Text`]!.trim() });
  }
  return found;
}

/**
 * Delivers a person's word on waiting work to the member it is for, once per word.
 *
 * Two words are delivered: a result sent back (with or without a reason), and something written on
 * work that still waits — an answer to a request, a remark on a result. An acceptance, a drop and the
 * host's own endings need no turn. Unassigned work and a proposal have nobody to tell.
 *
 * `by` is who spoke, when they wrote something (INV-2387): their words are them speaking in the work's
 * conversation, as if typed there, so a question the member asked beside the card is answered by them.
 * A send-back with no reason is a press, not speech, and names nobody.
 */
export function watchPersonWord(
  store: { onChange(listener: (task: Task) => void): unknown },
  isAgent: (id: string) => boolean,
  deliver: (task: Task, text: string, by: string | undefined) => void
): void {
  // The newest word told per task. A word is known by the id of the change it was read from (INV-2851), never by where that change
  // sits in the history: the history is capped, so the last place in it is the same number for every word once it is full (INV-2829).
  // A line written before lines had ids is known by when, who and what.
  const told = new Map<string, string>();
  store.onChange(task => {
    const found = settlement(task, isAgent);
    // Only the change just made: an answer already on the record when something else moves is not said again.
    if (found === undefined || found.index !== task.history.length - 1 || task.assigneeId === undefined || task.proposedBy !== undefined) return;
    if (found.receipt.what !== "returned" && found.receipt.what !== "answered") return;
    if (found.receipt.heard) return; // typed in the conversation: the member has it as the person's message already (answerTyped)
    const change = task.history[found.index]!, word = change.id ?? [change.at, change.by, change.note ?? ""].join("\u0000");
    if (told.get(task.id) === word) return;
    told.set(task.id, word);
    deliver(task, personWordLine(task, found.receipt), found.receipt.text !== undefined ? found.receipt.by : undefined);
  });
}

/**
 * The work a task is part of, by id: what a person's message must have been admitted to for it to answer the task's request,
 * and what a wake about the task is admitted under (task-attention.ts), including a cancelled one.
 */
export const workOf = (task: Task): string | undefined => task.workRoot?.state.id ?? task.pursuit?.workId ?? task.progress?.active?.workId;

/**
 * Whom a request waits on (INV-2329/2340, as for a question): the person whose work it is, else the person who asked for the
 * task; undefined when an agent asked for it, which makes it nobody's in particular.
 */
export const waitsOn = (task: Task, isAgent: (id: string) => boolean): string | undefined =>
  task.workRoot?.state.principal ?? (isAgent(task.requester) ? undefined : task.requester);

/**
 * Speaking in the conversation is the response to what the agent waits on there (INV-2491; INV-2384 for requests for words).
 * A person replies to a request the way anyone answers in a chat: by writing. Remembering to press Reply first is a rule a
 * person cannot keep (2026-11-30: Chris answered a "Please do" request in his own words and the card kept waiting). So the
 * person's next message in that conversation settles the newest unanswered request of that member there, whatever it
 * asked: to do something, to tell it something, a go-ahead, a check. The message stays what it was — their bubble,
 * delivered to the member as their message, in the work the request is part of — and it is also written on the task as
 * their word, by the one write a card's Reply makes, so the card becomes its answered line and nothing waits on them any
 * more. The write is marked `heard`, and `watchPersonWord` does not deliver it again: the member reads the words once, as
 * the person's message, and if they did not settle the matter it asks again.
 *
 * Only the newest unanswered request, waiting on the person who wrote (INV-2329/2340: somebody else speaking settles
 * nothing); an older one keeps waiting, and Reply on its card is how to answer that one. Never by typing: a result
 * delivered for acceptance (accepting ends a piece of work), and what is not a request on a task at all — the policy
 * gate's consent and the local computer's command and write cards (they grant a permission), a secret asked for, a
 * handover. One the person put off is not on show and is left alone; a press, a chat's task message and a message
 * admitted to other work answer nothing here.
 */
export function answerTyped(tasks: Pick<TaskStore, "list" | "update"> & { agents?: { has(id: string): boolean } | undefined }, agentId: string, message: InboundMessage, now = Date.now()): void {
  // Typed, not pressed: a card's press and a chat's task message are admitted unsteerable, to the work they name.
  if (!personMessage(message) || message.steerable === false || message.text.trim() === "") return;
  const conversation = message.conversation ?? "main", by = message.principalId ?? "web", isAgent = (id: string) => tasks.agents?.has(id) === true;
  const askedAt = (task: Task) => task.history.findLast(change => change.by === task.assigneeId && change.status === "blocked")?.at ?? "";
  const open = tasks.list().filter(task =>
    task.status === "blocked" && task.assigneeId === agentId && (task.conversation ?? "main") === conversation && task.proposedBy === undefined && askOf(task) !== undefined &&
    !(Date.parse(task.snoozeUntil ?? "") > now) && receiptOf(task, isAgent) === undefined &&
    (waitsOn(task, isAgent) ?? by) === by && (workOf(task) === undefined || workOf(task) === message.work?.id));
  const newest = open.sort((a, b) => askedAt(b).localeCompare(askedAt(a)))[0];
  if (newest !== undefined) tasks.update(newest.id, { note: message.text, heard: true }, by);
}
