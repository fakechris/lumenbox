/**
 * What the rebuilt page decides for itself (INV-1825) — which is as little as possible.
 *
 * docs/99 §4 is the contract: work has an execution state and an acceptance state, and the page
 * shows one word and one sentence for it. The server already reads those facts into `reading`
 * (work-reading.ts); these functions only choose the word, the group and the order. They are plain
 * functions shipped to the page as their own source, so the test and the page run the same code.
 */
import { owedWork } from "./decisions.ts";
import type { WorkReadingForPage } from "./page-protocol.ts";
import type { RoutineRun } from "../host/routine-runs.ts";

/** The word a row carries, and the colour family it belongs to. */
function goalPauseOf(row: { reading?: Pick<WorkReadingForPage, "phase" | "pausedReason"> }): string | undefined {
  const reason = row.reading?.pausedReason;
  return row.reading?.phase !== "dropped" && row.reading?.phase !== "ended" && reason !== "needs_person" ? reason : undefined;
}

function nextStateOf(row: { status: string; assigneeId?: string; workRoot?: unknown; origin?: { kind: string };
  receipt?: unknown; work?: { phase?: string }; reading?: { phase: string; blocker?: { kind: string }; pausedReason?: WorkReadingForPage["pausedReason"] } }): { key: string; tone: string } {
  const phase = row.reading?.phase ?? "";
  const blocker = row.reading?.blocker?.kind ?? "";
  if (phase === "proposal") return { key: "proposal", tone: "idle" };
  if (phase === "dropped") return { key: "stopped", tone: "idle" };
  // Done, and what still ran for it stopped by a person (INV-3294): both said, from the records as they are.
  if (phase === "ended") return { key: row.work?.phase === "cancelled" ? "doneStopped" : "done", tone: "done" };
  if (goalPauseOf(row)) return { key: "paused", tone: "idle" };
  if (phase === "review") return { key: "review", tone: "need" };
  if (phase === "checking") return { key: "checking", tone: "run" };
  if (phase === "working") return { key: "running", tone: "run" };
  if (phase === "queued" && row.status === "open" && row.origin?.kind === "user" && !row.workRoot && !row.work) {
    return { key: row.assigneeId ? "assigned" : "unassigned", tone: "idle" };
  }
  // Blocked and yet queued is one thing: the person answered and the member has not run on it (task-stage.ts, INV-3423; INV-2379).
  if (phase === "queued") return { key: row.status === "blocked" ? "answered" : "queued", tone: "run" };
  if (blocker === "handoff") return { key: "handoff", tone: "need" };
  if (blocker === "empty_output") return { key: "noReply", tone: "need" };
  // Waiting on a tool or after a failure is stuck; waiting on the person is theirs to answer.
  if (["capability", "failed", "interrupted", "model_auth_rejected"].includes(blocker)) return { key: "stuck", tone: "stuck" };
  // Answered, and the turn given the answer did not run to its end: not theirs to answer again, and nothing is moving.
  if (phase === "needs" && row.receipt && row.status === "blocked") return { key: "stuck", tone: "stuck" };
  if (phase === "needs" || blocker === "confirmation") return { key: "answer", tone: "need" };
  // A request between two slices of its own is still being worked on.
  if (blocker === "plan") return { key: "running", tone: "run" };
  return { key: "waiting", tone: "idle" };
}

/**
 * Which section of the work view a row sits in. "Waiting on you" is what waits on the person looking (`owed`: decisions.ts `owedWork`,
 * the judgement `/api/v1`'s `waitsOnMe` reads, INV-2773), a result to confirm too (docs/121 §5), whatever its word; work that needs a
 * person who is not them, or nobody in particular, is "Not waiting on you": a row's word says it needs somebody, never that it is theirs.
 */
function nextGroupOf(stateKey: string, owed = false): string {
  if (stateKey === "unassigned" || stateKey === "assigned" || stateKey === "paused") return "others";
  if (owed) return "you";
  if (stateKey === "running" || stateKey === "queued" || stateKey === "checking" || stateKey === "waiting" || stateKey === "answered") return "running";
  if (stateKey === "handoff" || stateKey === "answer" || stateKey === "stuck" || stateKey === "proposal" || stateKey === "noReply" || stateKey === "review") return "others";
  return "done";
}

/** The work view's sections for the person looking: each row by its word and whether it waits on them (`mine`: `/api/attention`'s). */
function nextWorkGroups<R extends { id: string; status: string; reading?: { phase: string } }>(rows: readonly R[], mine: readonly { ref: string; tasks?: readonly string[] }[]): Record<string, R[]> {
  const owed = new Set(owedWork(mine).map(item => item.ref));
  const groups: Record<string, R[]> = { running: [], you: [], others: [], done: [] };
  for (const row of rows) groups[nextGroupOf(nextStateOf(row).key, owed.has(row.id))]!.push(row);
  return groups;
}

/**
 * What does not wait on the person looking, by what it does wait on (INV-3242). One group, "Not waiting on you", said what its
 * rows were not: work that needs somebody else is apart from work set aside (paused at a limit, or left with no continuation),
 * and what was set aside over a week ago is folded. A row with no date is never folded away.
 */
function nextWorkSections<R extends { status: string; updatedAt?: string; reading?: { phase: string } }>(groups: Record<string, R[]>, now: number): Record<string, R[]> {
  const out: Record<string, R[]> = { running: groups.running ?? [], you: groups.you ?? [], waitingElse: [], unassigned: [], shelved: [], older: [], done: groups.done ?? [] };
  for (const row of groups.others ?? []) {
    const key = nextStateOf(row).key;
    if (key === "unassigned") { out.unassigned!.push(row); continue; }
    if (key !== "paused" && key !== "handoff") { out.waitingElse!.push(row); continue; }
    const at = Date.parse(row.updatedAt ?? "");
    (Number.isFinite(at) && now - at > 7 * 24 * 60 * 60 * 1000 ? out.older : out.shelved)!.push(row);
  }
  return out;
}

/** Which section of the inbox an attention item sits in. */
function nextInboxGroupOf(kind: string): string {
  if (kind === "approval" || kind === "outbox" || kind === "close-proposal" || kind === "reauthorize") return "approve";
  if (kind === "question" || kind === "unanswered") return "answer";
  if (kind === "review") return "review";
  if (kind === "paused" || kind === "undeliverable" || kind === "exception" || kind === "spend-limit" || kind === "provider-resting" || kind === "routine-paused" || kind === "boundary-probe" || kind === "credentials") return "stuck";
  return "other";
}

/** The newest progress a row has numbers for: how far, out of how many. Undefined when nothing was counted. */
function nextProgressOf(progress: { sources?: { processed?: number; total?: number; stale?: boolean; source?: string }[] } | undefined): { done: number; total: number } | undefined {
  const source = (progress?.sources ?? []).find(row => !row.stale && row.source !== "independent-verifier" && typeof row.total === "number" && row.total > 0);
  return source === undefined ? undefined : { done: Math.min(source.processed ?? 0, source.total!), total: source.total! };
}

/** How long ago, as the key of the phrase and its number. */
function nextAgo(iso: string | undefined, now: number): { key: string; n: number } {
  const minutes = Math.max(0, Math.floor((now - Date.parse(iso ?? "")) / 60_000));
  if (!Number.isFinite(minutes) || minutes < 1) return { key: "now", n: 0 };
  if (minutes < 60) return { key: "minutes", n: minutes };
  if (minutes < 60 * 24) return { key: "hours", n: Math.floor(minutes / 60) };
  return { key: "days", n: Math.floor(minutes / (60 * 24)) };
}

/**
 * What is in the way of work that waits on the person, which decides the buttons its card carries (INV-1923):
 * a result to look at, a go-ahead, words only they can give, something only they can do elsewhere, or a question with answers to choose from.
 * Undefined where there is nothing for them to press: work parked by a failure is not a request.
 */
function nextNeedOf(row: { status: string; receipt?: unknown; reading?: { phase: string; pausedReason?: WorkReadingForPage["pausedReason"] }; ask?: { kind: string }; choice?: { options?: string[] } }): string | undefined {
  if (goalPauseOf(row)) return undefined;
  if ((row.reading?.phase ?? "") === "review") return "delivery";
  if (row.status !== "blocked" || row.receipt) return undefined; // answered: nothing left to press on it, whoever moves next
  if (row.ask?.kind === "approve") return "release";
  if (row.ask?.kind === "tell") return "tell"; // words only the person can give: answered by replying in the conversation (INV-2384)
  if (row.ask !== undefined) return "act";
  return row.choice?.options?.length ? "answer" : undefined; // the answers the block offers, as the board keeps them: a later line does not take them away (INV-3422)
}

/** The ready-made times "later" offers, from now: this evening while there is one, tomorrow morning, and the Monday after. */
function nextLaterTimes(now: Date): { key: string; at: string }[] {
  const at = (days: number, hour: number): string => { const day = new Date(now); day.setDate(day.getDate() + days); day.setHours(hour, 0, 0, 0); return day.toISOString(); };
  const toMonday = (8 - now.getDay()) % 7 || 7;
  return [...(now.getHours() < 17 ? [{ key: "tonight", at: at(0, 18) }] : []), { key: "tomorrow", at: at(1, 9) }, { key: "monday", at: at(toMonday === 1 ? 8 : toMonday, 9) }];
}

/**
 * A message a person sent as a reply to something said: the quoted lines it opens with, and their own words after them.
 * Bracketed control lines a request may begin with ([offline] and the like) stay with their words.
 */
function nextQuotedParts(text: string): { quote: string; rest: string } | undefined {
  const lines = text.split("\n"), head: string[] = [], quoted: string[] = [];
  while (lines.length > 0 && /^\[[a-z-]+\]$/.test(lines[0]!.trim())) head.push(lines.shift()!);
  while (lines.length > 0 && (lines[0] === ">" || lines[0]!.startsWith("> "))) quoted.push(lines.shift()!.slice(2));
  if (quoted.length === 0) return undefined;
  while (lines.length > 0 && lines[0]!.trim() === "") lines.shift();
  return { quote: quoted.join("\n"), rest: [...head, ...lines].join("\n") };
}

/**
 * What kind of ending a routine run's outcome is, for everything that treats outcomes by kind (INV-3277): the words on a
 * row are per outcome, but which actions a run offers and whether it is still going are decided here and nowhere else.
 * Every outcome the host can record is listed, so a new one does not compile until it is given a kind.
 */
function nextRunKind(outcome: string): "ok" | "wrong" | "running" | "recorded" | "none" {
  const kinds: Record<RoutineRun["outcome"], "ok" | "wrong" | "running" | "recorded" | "none"> = {
    done: "ok", noop: "ok", unchanged: "ok", ended: "ok",
    partial: "wrong", blocked: "wrong", unreported: "wrong", failed: "wrong", interrupted: "wrong",
    running: "running", observed: "recorded", skipped: "none",
  };
  return (kinds as Record<string, "ok" | "wrong" | "running" | "recorded" | "none">)[outcome] ?? "none";
}

export const nextLogic = { nextStateOf, nextGroupOf, nextWorkGroups, nextWorkSections, nextInboxGroupOf, nextProgressOf, nextAgo, nextNeedOf, nextLaterTimes, nextQuotedParts, nextRunKind };

/** The same functions, as page source. */
export const NEXT_LOGIC_JS = [
  owedWork, goalPauseOf, nextStateOf, nextGroupOf, nextWorkGroups, nextWorkSections, nextInboxGroupOf, nextProgressOf, nextAgo, nextNeedOf, nextLaterTimes,
  nextQuotedParts, nextRunKind,
].map(fn => fn.toString()).join("\n");
