/**
 * The one line under a row's name or title (INV-1926).
 *
 * A member row said "Working" or the member's job title; a work row said a sentence from a fixed
 * table — a category, in words like "linked execution", not what this member is doing about this
 * work. The line is now chosen in one order for both rows:
 *
 *   1. what the member asks of the person: the title of the card it owes (person-ask.ts, the same
 *      reading the card above the conversation shows — nothing is parsed again here);
 *   2. what the member says it is doing now, in its own words (member-now.ts), while a turn is running
 *      and the words are fresh;
 *   3. the fixed words, said plainly and saying where the work is stuck (`ui.next.line.*`).
 *
 * One line per row and nothing added beside it: the line is cut to fit by its style, and the whole of
 * it is on hover and in what the row opens.
 */
import { NOW_FRESH_MS } from "./member-now.ts";

export const NEXT_LINE_JS = `
var NOW_FRESH_MS = ${NOW_FRESH_MS};

/** Whether a row still asks something of the person: a result to look at or a request nobody has answered, not put off. */
function waitsOnPerson(row) { return !!nextNeedOf(row) && !putOff(row) && !(row.status === "blocked" && row.mayAnswer === false); }

/** What a member asks of the person, in one line: the title of the card it owes, else the fixed words for that card. */
function askLine(row) {
  if (row.ask) return row.ask.title;
  if (nextNeedOf(row) === "delivery") return t("ui.next.line.reason.review");
  var asked = askedNote(row);
  return asked ? String(asked).split("\\n")[0] : t("ui.next.line.answer");
}

/** What a member says it is doing, while that can still be true: its turn is running and it said so in the last minutes. */
function nowLine(agent) {
  var now = agent && agent.facts && agent.facts.now;
  return now && Date.now() - Date.parse(now.at) <= NOW_FRESH_MS ? now : null;
}

/** A member row's line: what it asks of the person, else what it says it is doing, else what it is. */
function memberLine(agent) {
  var work = owedWork(next.mine);
  var owed = taskRows().filter(function (row) { return row.assigneeId === agent.id && waitsOnPerson(row) && work.some(function (item) { return item.ref === row.id; }); })
    .sort(function (a, b) { return String(a.updatedAt).localeCompare(String(b.updatedAt)); })[0];
  if (owed) return askLine(owed);
  var awaiting = agent.facts && agent.facts.awaiting;
  if (awaiting && awaiting.kind === "question" && awaiting.reason) return awaiting.reason;
  if (awaiting) return t(MSG["ui.next.line.await." + awaiting.kind] ? "ui.next.line.await." + awaiting.kind : "ui.next.line.await.other");
  // Waiting on somebody else in the sandbox (INV-2350): said, so the row is not idle, and never "waiting for you".
  var other = agent.facts && agent.facts.waitingOn;
  if (other) return other.name ? t("ui.next.line.waiting-on", { name: other.name }) : t("ui.next.line.waiting-on-other");
  var now = nowLine(agent);
  if (now) return now.text;
  return agentRunning(agent) ? t("ui.next.agent.working") : roleOf(agent);
}

/** An agent's role as a person reads it: a role the starter team ships with is a word in the tables; one a person wrote is theirs, as written. */
function roleOf(agent) {
  if (!agent) return "";
  var key = "ui.role." + String(agent.title || "").toLowerCase();
  return MSG[key] !== undefined ? t(key) : (agent.title || agent.description || "");
}

/** The member's line on the work it is about: the work its running turn is on, else the one piece it is doing in that conversation. */
function nowOnRow(row) {
  var now = nowLine(next.agents[row.assigneeId]);
  if (!now || row.status !== "doing") return "";
  if (now.taskId) return now.taskId === row.id ? now.text : "";
  var doing = taskRows().filter(function (other) { return other.assigneeId === row.assigneeId && other.status === "doing" && (other.conversation || "main") === now.conversation; });
  return doing.length === 1 && doing[0].id === row.id ? now.text : "";
}

/** The sentence under a work row's title: what the person is asked, else what the member says it is doing, else where the work stands. */
function reasonOf(row, notMine) {
  var state = nextStateOf(row).key;
  if ((state === "unassigned" || state === "assigned") && !row.ask && !row.waitingOn) {
    if ((row.blockers || []).some(liveDependency)) return t("ui.next.line.blocker.dependency");
    if (state === "unassigned") return t("ui.next.line.unassigned", { id: row.id });
    // A binding survives a failed attempt. It does not establish liveness or permission to retry.
    return t(row.boundWithoutRoot ? "ui.next.line.assignedBound" : "ui.next.line.assigned", { id: row.id });
  }
  var pause = goalPauseOf(row);
  if (pause) return t("ui.tf.pause." + pause);
  // What the agent itself asks of the person comes before any sentence from the table (INV-1923).
  if (row.ask && !putOff(row)) return row.ask.title;
  var owed = next.mine.concat(next.unread || []).filter(function (item) { return item.ref === row.id; })[0];
  if (owed && owedText(owed)) return owedText(owed);
  var said = nowOnRow(row);
  if (said) return said;
  // What a job is waiting on outside the agent — credentials it lacks, most often — is the reason, in the board's words.
  if (row.waitingOn) return row.waitingOn;
  var reading = row.reading || {};
  // Work that waits on a person who is not the one looking never says "waiting for you" (INV-2773).
  if (notMine && (reading.reason === "needs" || reading.reason === "review" || (reading.blocker && reading.blocker.kind === "confirmation"))) return t("ui.next.line.waiting-on-other");
  if (reading.blocker && MSG["ui.next.line.blocker." + reading.blocker.kind]) {
    var tools = (reading.blocker.tools || []).join(", ");
    return t("ui.next.line.blocker." + reading.blocker.kind) + (tools ? " (" + tools + ")" : "");
  }
  // Finished work needs no sentence: the word says it, and the panel has the result.
  if (state === "done" || state === "stopped") return "";
  return MSG["ui.next.line.reason." + reading.reason] ? t("ui.next.line.reason." + reading.reason) : "";
}

function reauthorizationLine(item) {
  var facts = item.reauthorization || {};
  var key = facts.automatic ? "automaticAfterAccess" : "replyAfterAccess";
  return t("ui.next.line.reauthorize." + key, {
    requester: facts.requesterName || t("ui.next.line.reauthorize.requester"),
  });
}

/** A row's line: one line, cut to fit by its style, and the whole of it on hover. */
function lineNode(cls, text) { var node = el("div", cls, text); if (text) node.title = text; return node; }

/** Work set aside over a week ago, folded under its group as old notices are in the inbox (INV-3242). */
function workOlderFold(rows, draw) {
  var older = el("details", "work-older");
  older.dataset.foldKey = "work-older";
  older.appendChild(el("summary", "group", t("ui.next.work.older", { n: rows.length })));
  rows.forEach(function (row) { older.appendChild(draw(row)); });
  return older;
}
`;
