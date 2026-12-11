/**
 * The page's store (INV-2853): what the page knows that the server told it, kept by id, and changed in one place.
 *
 * The page used to keep such things wherever they were first needed: an agent's `running` flag flipped by any
 * conversation's event, a topic's "working" mark set and cleared by events alone, each with its own idea of when it was
 * true. Here a slice is a plain object keyed by the id of the thing; `storeApply` is the one way an event changes it and
 * `storeInstall…` the one way a read does. Both are safe to repeat and to interleave:
 *
 *   - an event carries its position in the stream (`epoch:seq`); one at or before the last applied is a repeat and
 *     changes nothing;
 *   - a read carries the position it was true at (its `cursor`). It is installed, and the events the page has seen
 *     since that position are applied on top again, so a read that was slow loses nothing that happened meanwhile;
 *   - an event from before the position of the read that is installed is already in that read, and is not applied
 *     to it a second time;
 *   - a read older than the one already installed is dropped; one that cannot be completed, because the events between
 *     it and now were lost, asks to be read again;
 *   - another epoch (the host restarted) or a `reset` (the stream's buffer no longer reaches back) keeps what is shown
 *     and holds nothing to replay: the next read is the truth.
 *
 * The first slice is the turns in flight: the server's one answer to "is something running here" (agents/in-flight.ts),
 * by turn id, with the conversations where no turn could be started.
 *
 * The second is the work (`tasks`), by task id. Its events name a task and carry no row, so an event marks the row as
 * to be read (`dirty`, with the event's position) and the page reads those rows by id; a row is held with the position
 * it was true at, so a row read earlier never replaces one read later, and an event from before a row's position does
 * not ask for it again. What is to be read is kept by id, not as a log, so nothing can fall off its end.
 *
 * These are plain functions shipped to the page as their own source (as next-logic-ui.ts is), so the tests and the page
 * run the same code. They name each other as globals: nothing here may close over an import.
 */

export interface StorePosition { epoch: string; seq: number }
export interface FlightTurn { turnId: string; agentId: string; conversation: string; executionId?: string }
/** A conversation where a turn could not be started on what was sent (bus-event.ts `FailedWhere`, scope "conversation"). */
export interface Stall { agentId: string; conversation: string; /** The messages no turn could be started on: the mark goes on them. */ messageIds: string[]; error: string; seq?: number }
/** What `GET /api/state` says of the turns in flight, with the stream position it was true at. */
export interface FlightSnapshot { cursor: string; turns: FlightTurn[]; stalled: Stall[] }
export interface StoreEvent { type: string; taskId?: string; questionId?: string; question?: string; agentId?: string; conversation?: string; turnId?: string; executionId?: string; scope?: string; messageIds?: string[]; error?: string }
export interface FlightSlice {
  /** Counts every change, so a view can tell whether what it drew is still what is held. */
  rev: number;
  /** The position of the read that is installed; null before any. */
  cursor: StorePosition | null;
  turns: Record<string, FlightTurn>;
  /** Turns known to have ended: a start that arrives after its own end does not bring the turn back. */
  ended: Record<string, true>;
  stalled: Record<string, Stall>;
  /** Where in the stream each conversation last had a turn start: a stall from before it is no longer true. */
  started: Record<string, number>;
  /** The slice's events since the installed read, to apply again over a later one. */
  log: { seq: number; event: StoreEvent }[];
  /** The newest position that can no longer be replayed from; a read from before it cannot be completed. */
  lost: number;
}
/** A piece of work as the list shows it (task-list-routes.ts): the page reads its fields, the store only its id. */
export interface TaskRow { id: string; [field: string]: unknown }
/**
 * A read of the work, with the stream position it was true at. The whole list: `tasks` in order. Rows asked for by id:
 * `tasks` are those of them that are listed, and `head` the ids of the whole list in order as of the same position.
 */
export interface TasksSnapshot { position?: string; tasks: TaskRow[]; head?: string[] }
export interface TasksSlice {
  rev: number;
  /** The position at which the list's order, and so which work is on it, was last read. */
  cursor: StorePosition | null;
  rows: Record<string, TaskRow>;
  /** For each id read, the position its row (or its absence) was true at. */
  at: Record<string, number>;
  order: string[];
  /** Work an event named since its row was read: the position of the newest such event. A read at or after it settles it. */
  dirty: Record<string, number>;
  /** The newest position the stream could not be followed across; a read from before it cannot be completed. */
  lost: number;
  /** The rows in order, built once for each `rev`. */
  list: TaskRow[] | null;
}
export interface PageStore {
  /** The stream the page is on, and the last position applied from it. */
  epoch: string; seq: number;
  /** Streams the page has left behind (the host restarted): a read from one of them is old, whenever it arrives. */
  past: Record<string, true>;
  flight: FlightSlice;
  tasks: TasksSlice;
  /**
   * The person asked to stop the turn in this conversation: by conversation, with the turn it was pressed on (""
   * when the page did not know it yet) and which press it was. Kept here and not on the live turn's own object,
   * which every read of the thread replaces (04-F9).
   */
  stops: Record<string, { turnId: string; press: number }>;
  presses: number;
  /**
   * Questions that lapsed unanswered while this page was open, by the question's own id. One the record cannot name is
   * kept by its words within its own agent and conversation, never across them (04-F15, 03-F12).
   */
  expired: Record<string, true>;
  /**
   * What the page holds between redraws that no event changes: which read of an agent's conversations is the newest
   * asked, the previews of delivered files already built, the skills read for the composer's menu. Here, and not in
   * variables of the scripts that use them, so the page's state has one owner.
   */
  /**
   * The page's lists that are read whole (who is here, what waits on the person, the work, the sandboxes): for each,
   * the number of the newest read asked and of the one that is held. An answer older than what is held is dropped.
   */
  reads: Record<string, { asked: number; held: number; timer?: unknown; loading?: boolean; again?: boolean }>;
  ui: { conversationAsked: number; deliveredPreviews: { panel: Record<string, unknown>; review: Record<string, unknown> }; skillLoad: { agent: string; skills: unknown[] } | null };
}
export interface StoreChange { duplicate: boolean; reset: boolean; flight: boolean; expired: boolean; /** Work was named whose row is now to be read. */ tasks: boolean }

function storeNew(): PageStore {
  return {
    epoch: "", seq: 0, past: {}, stops: {}, presses: 0, expired: {}, reads: {},
    ui: { conversationAsked: 0, deliveredPreviews: { panel: {}, review: {} }, skillLoad: null },
    flight: { rev: 0, cursor: null, turns: {}, ended: {}, stalled: {}, started: {}, log: [], lost: -1 },
    tasks: { rev: 0, cursor: null, rows: {}, at: {}, order: [], dirty: {}, lost: -1, list: null } };
}

/** A stream position, `epoch:seq`, or null when the text is not one. */
function storePosition(id: string | null | undefined): StorePosition | null {
  const match = /^(.*):(\d+)$/.exec(id || "");
  return match ? { epoch: match[1]!, seq: Number(match[2]) } : null;
}

function storeKey(agentId: string, conversation: string): string {
  return agentId + "\n" + conversation;
}

/**
 * Whether an event may have changed what a conversation's record says. Words and steps as they stream have not; anything
 * else that names the conversation may have, so a view of the record reads it again. The rule is "everything but", so
 * an event type added later is covered without anybody remembering to list it.
 */
function storeRecordEvent(type: string): boolean {
  return ["text", "tool_start", "tool_end", "round", "usage", "retrying", "compacted", "delegate_call", "interim", "aborted", "stuck", "turn_budget_hit",
    "turn_started", "turn_ended", "step_interrupted", "surface", "fork_update", "reaction", "reset"].indexOf(type) < 0;
}

/** One event applied to the turns in flight. True when it changed them. Repeating it, or giving a turn's end before its start, ends in the same place. */
function storeFlightEvent(flight: FlightSlice, event: StoreEvent, seq: number): boolean {
  const agentId = event.agentId, conversation = event.conversation;
  if (!agentId || !conversation) return false;
  const key = storeKey(agentId, conversation);
  if (event.type === "turn_started" && event.turnId) {
    let changed = false;
    const before = flight.started[key];
    if (before === undefined || before < seq) flight.started[key] = seq;
    const stall = flight.stalled[key];
    if (stall && (stall.seq === undefined || stall.seq <= seq)) { delete flight.stalled[key]; changed = true; }
    if (!flight.ended[event.turnId] && !flight.turns[event.turnId]) {
      flight.turns[event.turnId] = { turnId: event.turnId, agentId: agentId, conversation: conversation, executionId: event.executionId };
      changed = true;
    }
    return changed;
  }
  if (event.type === "turn_ended" && event.turnId) {
    const had = !!flight.turns[event.turnId];
    flight.ended[event.turnId] = true;
    delete flight.turns[event.turnId];
    return had;
  }
  if (event.type === "turn_failed" && event.scope === "conversation") {
    const since = flight.started[key];
    if (since !== undefined && since > seq) return false; // a turn has started there since: it is no longer true
    const was = flight.stalled[key];
    if (was && was.error === event.error && was.seq === seq) return false;
    flight.stalled[key] = { agentId: agentId, conversation: conversation, messageIds: (event.messageIds || []).slice(), error: event.error || "", seq: seq };
    return true;
  }
  return false;
}

function storeFlightType(type: string): boolean {
  return type === "turn_started" || type === "turn_ended" || type === "turn_failed";
}

/**
 * The one way an event changes the store. `id` is the stream's id for it (`epoch:seq`); an event with none is applied
 * as it comes. Says what changed, so the caller draws only that.
 */
function storeApply(store: PageStore, event: StoreEvent, id?: string | null): StoreChange {
  const change: StoreChange = { duplicate: false, reset: false, flight: false, expired: false, tasks: false };
  if (!event || typeof event.type !== "string") return change;
  const at = storePosition(id), flight = store.flight;
  if (at && store.epoch === at.epoch && at.seq <= store.seq) { change.duplicate = true; return change; }
  const restarted = !!at && store.epoch !== "" && store.epoch !== at.epoch;
  if (event.type === "reset" || restarted) {
    // Nothing held can be replayed across the gap. A read already installed from the new epoch stays the truth.
    change.reset = true;
    flight.log = [];
    flight.lost = at ? at.seq : store.seq;
    if (restarted) store.past[store.epoch] = true;
    if (flight.cursor && at && flight.cursor.epoch !== at.epoch) flight.cursor = null;
    storeTasksLost(store.tasks, at, at ? at.seq : store.seq, restarted);
  }
  if (at) { store.epoch = at.epoch; store.seq = at.seq; }
  if (event.type === "task_changed" && event.taskId) { change.tasks = storeTaskEvent(store.tasks, event.taskId, at ? at.seq : store.seq); return change; }
  if (event.type === "question_expired" && event.agentId) {
    storeExpiredKeys(event.agentId, event.conversation || "main", event).forEach(function (key) { if (!store.expired[key]) { store.expired[key] = true; change.expired = true; } });
    return change;
  }
  if (event.type === "reset" || !storeFlightType(event.type)) return change;
  // The read that is installed was true at a later position: it already holds whatever this event says.
  if (at && flight.cursor && flight.cursor.epoch === at.epoch && at.seq <= flight.cursor.seq) return change;
  const seq = at ? at.seq : store.seq;
  // A turn started or ended in a conversation: whatever was asked of the turn before is over.
  if (event.agentId && event.conversation && event.type !== "turn_failed") storeStopOver(store, event.agentId, event.conversation);
  if (at) {
    flight.log.push({ seq: seq, event: event });
    if (flight.log.length > 256) flight.lost = Math.max(flight.lost, flight.log.shift()!.seq);
  }
  if (storeFlightEvent(flight, event, seq)) { flight.rev++; change.flight = true; }
  return change;
}

/**
 * An event named a piece of work: its row is to be read, unless what is held of it was read at or after the event. True
 * when it is now to be read and was not before. Repeating it, or giving two of them in either order, ends in the same place.
 */
function storeTaskEvent(tasks: TasksSlice, taskId: string, seq: number): boolean {
  const read = tasks.at[taskId], known = read !== undefined ? read : tasks.rows[taskId] === undefined && tasks.cursor ? tasks.cursor.seq : -1;
  if (known >= seq) return false; // the row held, or the list that does not have it, already says what this event did
  const before = tasks.dirty[taskId];
  if (before !== undefined && before >= seq) return false;
  tasks.dirty[taskId] = seq;
  return before === undefined;
}

/** The stream could not be followed across `seq` (a reset, a gap, another life of the host): reads from before it cannot be completed. */
function storeTasksLost(tasks: TasksSlice, at: StorePosition | null, seq: number, restarted: boolean): void {
  tasks.lost = seq;
  // Positions of another life of the host say nothing about this one's: what is shown stays, and is nobody's truth until read again.
  if (restarted || (tasks.cursor && at && tasks.cursor.epoch !== at.epoch)) { tasks.cursor = null; tasks.at = {}; tasks.dirty = {}; }
}

/** The ids whose rows are to be read. */
function storeTasksDirty(store: PageStore): string[] {
  return Object.keys(store.tasks.dirty);
}

/** The work, in the list's order. The same array until the slice changes. */
function storeTaskRows(store: PageStore): TaskRow[] {
  const tasks = store.tasks;
  if (!tasks.list) tasks.list = tasks.order.filter(function (id) { return !!tasks.rows[id]; }).map(function (id) { return tasks.rows[id]!; });
  return tasks.list;
}

/**
 * Installs a read of the whole list. "installed": it is the list held now; a row read by id at a later position than
 * the list stays as it is, and work an event named after the list's position is still to be read (storeTasksDirty).
 * "stale": older than what is held, or of a life of the host the page has left. "again": the stream was lost between
 * it and now, so what it missed cannot be known.
 */
function storeInstallTasks(store: PageStore, snapshot: TasksSnapshot): "installed" | "stale" | "again" {
  const tasks = store.tasks, at = storePosition(snapshot && snapshot.position);
  const sameStream = !!at && (store.epoch === "" || store.epoch === at.epoch);
  if (at && (store.past[at.epoch] || (tasks.cursor && tasks.cursor.epoch === at.epoch && at.seq < tasks.cursor.seq))) return "stale";
  if (at && sameStream && at.seq < tasks.lost) return "again";
  const fresh = !at || !sameStream || (!!tasks.cursor && tasks.cursor.epoch !== at.epoch);
  const rows: Record<string, TaskRow> = {}, read: Record<string, number> = {}, dirty: Record<string, number> = {};
  (snapshot.tasks || []).forEach(function (row) {
    const held = fresh ? undefined : tasks.at[row.id];
    if (at && held !== undefined && held > at.seq && tasks.rows[row.id]) { rows[row.id] = tasks.rows[row.id]!; read[row.id] = held; }
    else { rows[row.id] = row; if (at) read[row.id] = at.seq; }
  });
  if (!fresh && at) Object.keys(tasks.dirty).forEach(function (id) { if (tasks.dirty[id]! > at.seq) dirty[id] = tasks.dirty[id]!; });
  tasks.rows = rows; tasks.at = read; tasks.dirty = dirty; tasks.order = (snapshot.tasks || []).map(function (row) { return row.id; });
  tasks.cursor = at;
  if (at && !sameStream) tasks.lost = -1; // another life of the host: what was lost in the old one is not this one's
  tasks.rev++; tasks.list = null;
  return "installed";
}

/**
 * Installs rows that were asked for by id (`asked`). Each is taken unless what is held of it was read later; one asked
 * for and not answered is no longer on the list. The list's order as of the same read is taken by the same rule, and
 * work it names that is not held is to be read. "stale" when the read is of another life of the host, or from before
 * the stream was lost: what it was asked for stays to be read.
 */
function storeInstallTaskRows(store: PageStore, snapshot: TasksSnapshot, asked: string[]): "installed" | "stale" {
  const tasks = store.tasks, at = storePosition(snapshot && snapshot.position);
  if (!at || store.past[at.epoch] || (store.epoch !== "" && store.epoch !== at.epoch) || (tasks.cursor && tasks.cursor.epoch !== at.epoch) || at.seq < tasks.lost) return "stale";
  const got: Record<string, TaskRow> = {};
  (snapshot.tasks || []).forEach(function (row) { got[row.id] = row; });
  asked.forEach(function (id) {
    const held = tasks.at[id];
    if (held === undefined || held <= at.seq) {
      if (got[id]) tasks.rows[id] = got[id]!; else delete tasks.rows[id];
      tasks.at[id] = at.seq;
    }
    if (tasks.dirty[id] !== undefined && tasks.dirty[id]! <= at.seq) delete tasks.dirty[id];
  });
  if (snapshot.head && (!tasks.cursor || tasks.cursor.seq <= at.seq)) {
    const listed: Record<string, true> = {};
    snapshot.head.forEach(function (id) {
      listed[id] = true;
      // On the list and not held: its row is to be read, by a read at least as late as this one.
      if (!tasks.rows[id] && (tasks.dirty[id] === undefined || tasks.dirty[id]! < at.seq) && (tasks.at[id] === undefined || tasks.at[id]! < at.seq)) tasks.dirty[id] = at.seq;
    });
    Object.keys(tasks.rows).forEach(function (id) { if (!listed[id] && (tasks.at[id] === undefined || tasks.at[id]! <= at.seq)) delete tasks.rows[id]; });
    tasks.order = snapshot.head.slice(); tasks.cursor = at;
  }
  tasks.rev++; tasks.list = null;
  return "installed";
}

/** One of the page's lists, by name: made the first time it is asked for. */
function storeRead(store: PageStore, name: string): { asked: number; held: number; timer?: unknown; loading?: boolean; again?: boolean } {
  if (!store.reads[name]) store.reads[name] = { asked: 0, held: 0 };
  return store.reads[name]!;
}

/** A read of a list is asked: the number its answer must show. */
function storeAsk(store: PageStore, name: string): number {
  return ++storeRead(store, name).asked;
}

/** Whether the answer asked as `asked` is newer than what the list holds. If so it is what the list holds now; if not it is dropped. */
function storeTake(store: PageStore, name: string, asked: number): boolean {
  const read = storeRead(store, name);
  if (asked <= read.held) return false;
  read.held = asked;
  return true;
}

/**
 * Where the stream stands as a connection begins (its `checkpoint`): the server sends it after replaying what the
 * page asked to be caught up on. "first": the page had no position and takes this one; a read from before it cannot be
 * completed. "same": nothing was missed. "gap": the stream is ahead of the page, or is another host's, with nothing
 * replayed between — events were missed, and the caller treats it as it treats `reset`. A gap changes nothing here.
 */
function storeCheckpoint(store: PageStore, id: string | null | undefined): "first" | "same" | "gap" {
  const at = storePosition(id), flight = store.flight;
  if (!at) return "same";
  if (store.epoch === "") {
    // A read already installed from before this position may have missed what happened in between.
    if ([flight.cursor, store.tasks.cursor].some(function (read) { return !!read && (read.epoch !== at.epoch || read.seq < at.seq); })) return "gap";
    store.epoch = at.epoch; store.seq = at.seq; flight.lost = Math.max(flight.lost, at.seq); store.tasks.lost = Math.max(store.tasks.lost, at.seq);
    return "first";
  }
  return store.epoch !== at.epoch || at.seq > store.seq ? "gap" : "same";
}

/**
 * Installs a read of the turns in flight. "installed": it is what is held now, with the events seen since its position
 * applied over it. "stale": an older read than the one held, dropped. "again": the events between it and now were lost,
 * so it cannot be brought up to date and must be read again.
 */
function storeInstallFlight(store: PageStore, snapshot: FlightSnapshot): "installed" | "stale" | "again" {
  const flight = store.flight, at = storePosition(snapshot && snapshot.cursor);
  const sameStream = !!at && (store.epoch === "" || store.epoch === at.epoch);
  if (at && (store.past[at.epoch] || (flight.cursor && flight.cursor.epoch === at.epoch && at.seq < flight.cursor.seq))) return "stale";
  if (at && sameStream && at.seq < flight.lost) return "again";
  const replay = at && sameStream ? flight.log.filter(function (row) { return row.seq > at.seq; }) : [];
  flight.turns = {}; flight.ended = {}; flight.stalled = {}; flight.started = {};
  (snapshot.turns || []).forEach(function (turn) { flight.turns[turn.turnId] = { turnId: turn.turnId, agentId: turn.agentId, conversation: turn.conversation, executionId: turn.executionId }; });
  (snapshot.stalled || []).forEach(function (stall) {
    flight.stalled[storeKey(stall.agentId, stall.conversation)] = { agentId: stall.agentId, conversation: stall.conversation, messageIds: (stall.messageIds || []).slice(), error: stall.error, seq: at ? at.seq : undefined };
  });
  replay.forEach(function (row) { storeFlightEvent(flight, row.event, row.seq); });
  flight.log = replay;
  flight.cursor = at;
  if (at && !sameStream) flight.lost = -1; // another life of the host: what was lost in the old one is not this one's
  // A stop asked of a turn that the read no longer holds is over with it.
  Object.keys(store.stops).forEach(function (key) {
    const asked = store.stops[key]!;
    if (!Object.keys(flight.turns).some(function (id) { const turn = flight.turns[id]!; return storeKey(turn.agentId, turn.conversation) === key && turn.turnId === asked.turnId; })) delete store.stops[key];
  });
  flight.rev++;
  return "installed";
}

/** Whether the agent has a turn in flight, in any of its conversations. */
function storeAgentRunning(store: PageStore, agentId: string): boolean {
  return Object.keys(store.flight.turns).some(function (id) { return store.flight.turns[id]!.agentId === agentId; });
}

/** The turn writing in this conversation, if one is. */
function storeRunningIn(store: PageStore, agentId: string, conversation: string): FlightTurn | undefined {
  const id = Object.keys(store.flight.turns).filter(function (turnId) {
    const turn = store.flight.turns[turnId]!;
    return turn.agentId === agentId && turn.conversation === conversation;
  })[0];
  return id === undefined ? undefined : store.flight.turns[id];
}

/** The person pressed Stop on the turn in this conversation. Says which press it was, for the one that may have to take it back. */
function storeStop(store: PageStore, agentId: string, conversation: string): number {
  const running = storeRunningIn(store, agentId, conversation);
  store.stops[storeKey(agentId, conversation)] = { turnId: running ? running.turnId : "", press: ++store.presses };
  return store.presses;
}

/** The server refused that press: it is taken back, unless the turn ended or another press was made since. True when it was. */
function storeStopRefused(store: PageStore, agentId: string, conversation: string, press: number): boolean {
  const key = storeKey(agentId, conversation), asked = store.stops[key];
  if (!asked || asked.press !== press) return false;
  delete store.stops[key];
  return true;
}

/** A turn started or ended in this conversation: a stop asked before it is over. */
function storeStopOver(store: PageStore, agentId: string, conversation: string): void {
  delete store.stops[storeKey(agentId, conversation)];
}

/** Whether the turn now in this conversation is one the person asked to stop: the press was on it, or on a turn the page could not name and none has started since. */
function storeStopping(store: PageStore, agentId: string, conversation: string): boolean {
  const asked = store.stops[storeKey(agentId, conversation)], running = storeRunningIn(store, agentId, conversation);
  return !!asked && (!running || asked.turnId === "" || asked.turnId === running.turnId);
}

/** What a lapsed question is kept under: its id; and, for a record that cannot name it, its words in its own agent and conversation. */
function storeExpiredKeys(agentId: string, conversation: string, asked: { questionId?: string; question?: string }): string[] {
  const words = "words:" + storeKey(agentId, conversation) + "\n" + (asked.question || "");
  return asked.questionId ? ["id:" + asked.questionId, words] : [words];
}

/** Whether this question, as the record shows it, lapsed unanswered. */
function storeExpired(store: PageStore, agentId: string, conversation: string, asked: { questionId?: string; question?: string }): boolean {
  return !!store.expired[storeExpiredKeys(agentId, conversation, asked)[0]!];
}

/** The person asked again: the lapsed question is no longer what is shown. */
function storeExpiredOver(store: PageStore, agentId: string, conversation: string, asked: { questionId?: string; question?: string }): void {
  const words = storeExpiredKeys(agentId, conversation, { question: asked.question })[0]!;
  storeExpiredKeys(agentId, conversation, asked).concat([words]).forEach(function (key) { delete store.expired[key]; });
}

/** Why no turn could be started on what was sent in this conversation, while that is still so. */
function storeStalled(store: PageStore, agentId: string, conversation: string): Stall | undefined {
  return store.flight.stalled[storeKey(agentId, conversation)];
}

/** Why no turn could be started on one of these messages of this conversation, while that is still so: what its bubble says. */
function storeNotStarted(store: PageStore, agentId: string, conversation: string, messageIds: readonly string[] | undefined): Stall | undefined {
  const stall = storeStalled(store, agentId, conversation);
  return stall && (messageIds || []).some(function (id) { return stall.messageIds.indexOf(id) >= 0; }) ? stall : undefined;
}

export const pageStore = { storeNew, storePosition, storeKey, storeRecordEvent, storeFlightEvent, storeFlightType, storeApply,
  storeTaskEvent, storeTasksLost, storeTasksDirty, storeTaskRows, storeInstallTasks, storeInstallTaskRows,
  storeRead, storeAsk, storeTake, storeCheckpoint, storeInstallFlight, storeAgentRunning, storeRunningIn, storeStalled, storeNotStarted,
  storeStop, storeStopRefused, storeStopOver, storeStopping, storeExpiredKeys, storeExpired, storeExpiredOver };

/** The store's functions as the page runs them, and the page's one store. */
export const PAGE_STORE_JS = `${Object.values(pageStore).map(fn => fn.toString()).join("\n")}
var store = storeNew();`;
