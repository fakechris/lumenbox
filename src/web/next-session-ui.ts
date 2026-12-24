/**
 * One session in the middle of the page (INV-3300). The main conversation, a timed task's conversation, one run of it and
 * a background run are the same thing to a reader: what was said, the work folded, and a place to say the next thing. So
 * they are one target of the chat (`chat.agentId`, `chat.conversation`) drawn by the one thread, never a panel of their
 * own. What a session is of is kept beside the target in `chat.session`: its label, and for one run of a timed task the
 * run and its task, whose entries are read from the run's own record instead of the whole conversation.
 *
 * Saying something in a session says it in that conversation. A background run is the exception for now: nothing reads a
 * person's words there once it has ended, so its page says so and points at the conversation it came from.
 */
export const NEXT_SESSION_CSS = `
.session-crumb { display: flex; align-items: center; gap: 6px; flex: 1 1 0; min-width: 0; overflow: hidden; color: var(--muted); font-size: 13px; }
.session-crumb > * { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.session-crumb > :first-child { flex-shrink: 0; }
.session-crumb button { border: 0; background: none; padding: 0; color: inherit; font: inherit; cursor: pointer; text-decoration: underline dotted; }
.session-crumb .here { color: var(--ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.session-note { margin: 0 auto; padding: 10px 16px; color: var(--muted); font-size: 13px; text-align: center; }
`;

export const NEXT_SESSION_JS = `
/** Opens a session of an agent in the middle: a conversation of its, or with about.run one run of a timed task. */
function openSession(agentId, conversation, about) {
  var now = about && about.run ? String(about.run.run || "") : "";
  // The same page asked for again keeps what it has read: only another target starts over (setChatTarget, the one reset).
  if (setChatTarget(agentId, conversation, now) || !chat.session) chat.session = about || null;
  else Object.keys(about || {}).forEach(function (key) { if (chat.session[key] === undefined) chat.session[key] = about[key]; });
  if (now && chat.loadedFor !== agentId) next.scrollTop = 0; // a run is read from its beginning
  openChat(agentId, conversation, now);
}

/**
 * What this page is of, asked by everything that acts on "the conversation": what is searched and exported, which topics
 * are shown and counted as seen, whose work and files stand beside it, and what its link names. The main conversation is
 * the agent's whole: its topics are drawn in it and are part of it. Any other session is itself and nothing else.
 */
function sessionIsMain() { return chat.conversation === "main"; }
/** The link that opens this page again: the agent, and for a session what sessionAddress names of it. */
function sessionLink() {
  var url = new URL(location.origin + "/");
  url.searchParams.set("agent", chat.agentId);
  if (sessionIsMain()) url.searchParams.set("conversation", "main"); else sessionAddress(url);
  return url.href;
}
/**
 * After the person's words were sent from an earlier run's page: they are in the timed task's conversation, so the page
 * becomes that. True when it did. Asked by the send itself, never by an event: what another window sends moves nothing here.
 */
function sessionSaid() {
  var about = chat.session, run = about && about.run;
  if (!run || (typeof nextRunKind === "function" && nextRunKind(run.outcome) === "running")) return false;
  openSession(chat.agentId, chat.conversation, { routine: about.routine });
  return true;
}
function sessionRunId() { return chat.session && chat.session.run ? String(chat.session.run.run || "") : ""; }
/**
 * Whether something recorded for one of the agent's conversations — a piece of work, a receipt, something waiting on the
 * person, a card to reply on — belongs on this page. Such a record names its conversation, never the run it came of: so
 * the page of one run of a timed task shows none of them, and they stand on the timed task's whole conversation.
 */
function sessionShows(conversation) { return !sessionRunId() && (conversation || "main") === chat.conversation; }
/** Whether a piece of work is pinned on this page: all of the agent's in its main conversation, a session's own in a session. */
function sessionHolds(row) { return sessionIsMain() || sessionShows(row.conversation); }
function sessionIsBackground(conversation) { return (conversation || chat.conversation).indexOf("fork/") === 0; }

/** A background run's record as it is read: its closing line for the agent that sent it (HANDOFF: {...}) is the host's, not something it said. */
function forkWordsOnly(entries) {
  return entries.filter(function (entry) {
    if (entry.kind !== "text" || entry.role !== "assistant" || typeof entry.text !== "string") return true;
    entry.text = forkVisibleText(entry.text); return entry.text !== "";
  });
}

/** The background run this session is the page of: what it was opened with, else the row the agent's conversations list holds of it. */
function sessionFork(agent) {
  var about = chat.session || (chat.session = {});
  // Its whole record comes with this page's own read (forksOnPage): from then on that is the run, kept as events move it.
  var own = (chat.forks || []).filter(function (fork) { return fork.child === chat.conversation; })[0];
  if (own) { about.fork = typeof forkLater === "function" ? forkLater(about.fork, own) : own; about.parent = own.parent || about.parent; about.label = about.label || clip(String(own.title || own.brief || ""), 60); return about.fork; }
  if (about.fork) return about.fork;
  if (chat.topicsFor !== agent.id || typeof forkFromRow !== "function") return null;
  (chat.conversations || []).forEach(function (row) {
    (row.forks || []).forEach(function (one) { if (one.id === chat.conversation) { about.fork = forkFromRow(one, row.id, agent.id); about.parent = row.id; about.label = about.label || clip(one.title || one.brief || "", 60); } });
  });
  return about.fork || null;
}

/** What this session is called: what it was opened as, else what its conversation is known by. */
function sessionLabel() {
  var about = chat.session || {};
  if (about.label) return about.label;
  if (about.routine && about.routine.name) return about.routine.name;
  nameConversation(chat.agentId, chat.conversation, function () { if (next.view === "chat") render(); });
  return conversationLabel(chat.conversation);
}

/**
 * The line over a session saying where it is: the agent's main conversation (one press back to it), what it came from,
 * and itself. Nothing over the main conversation. A background run's page takes the composer away and says why.
 */
function sessionCrumb(agent) {
  var crumb = $("session-crumb"), note = $("session-note");
  if (!crumb) return;
  var inside = !!agent && !sessionIsMain();
  crumb.hidden = !inside; crumb.replaceChildren(); if (note) note.hidden = true;
  if (!inside) return;
  var fork = sessionIsBackground() ? sessionFork(agent) : null; // before the line is drawn: it names where the run came from
  var home = el("button", "", t("ui.next.chat.main")), about = chat.session || {};
  home.type = "button";
  // A teammate's work on a request goes back to the conversation that asked for it, where the page knows which that was;
  // anything else goes back to this agent's main conversation.
  var asker = about.askedBy;
  if (asker) home.textContent = (next.agents[asker.agentId] || {}).name || asker.name || t("ui.next.chat.main");
  home.addEventListener("click", function () {
    if (!asker) openChat(agent.id);
    else if (asker.session) openSession(asker.agentId, asker.conversation, asker.session); else openChat(asker.agentId, asker.conversation);
  });
  crumb.appendChild(home); crumb.appendChild(el("span", "", "›"));
  if (about.run && about.routine) {
    var whole = el("button", "", about.routine.name || about.routine.slug || "");
    whole.type = "button";
    whole.addEventListener("click", function () { openSession(agent.id, chat.conversation, { routine: about.routine }); });
    crumb.appendChild(whole); crumb.appendChild(el("span", "", "›"));
    crumb.appendChild(el("span", "here", typeof runWhen === "function" ? runWhen(about.run.at) : String(about.run.at || "")));
  } else {
    var from = about.parent && about.parent !== "main" ? about.parent : "";
    if (from) {
      var sent = el("button", "", conversationLabel(from));
      sent.type = "button";
      sent.addEventListener("click", function () { showConversation(agent.id, from); });
      crumb.appendChild(sent); crumb.appendChild(el("span", "", "›"));
    }
    crumb.appendChild(el("span", "here", sessionLabel()));
  }
  if (about.run && chat.loadedFor === agent.id && typeof runHead === "function") $("view").appendChild(runHead(about));
  if (typeof sessionIsAsked === "function" && sessionIsAsked()) {
    $("composer").hidden = true;
    if (note) { note.hidden = false; note.textContent = t("ui.next.session.askedNote", { name: agent.name }); }
    return;
  }
  if (!sessionIsBackground()) return;
  // A background run: what it is and what can be done about it stand over its record; nothing is written to it directly.
  if (typeof forkVisibleText === "function") chat.entries = forkWordsOnly(chat.entries);
  if (fork && typeof forkHead === "function") $("view").appendChild(forkHead(agent, fork));
  $("composer").hidden = true;
  if (note) { note.hidden = false; note.textContent = t("ui.next.session.backgroundNote"); }
}

/**
 * A page read from its own record does not go through the conversation's read (next-chat-sync.ts), so that read's state is
 * ended here. Left as it was, a conversation that was mid-read when this page opened still counted as being read on the way
 * back: no read was started and the page stayed empty.
 */
function sessionReadsAlone() { if (typeof chatSync !== "undefined" && chatSync.key !== chatTarget()) chatSyncReset(); }

/**
 * Reads one run's own entries in place of the conversation's (loadThread asks first). True when this session is a run and
 * the read is under way; the run's record is asked again whenever the conversation's would be, so a run still going is
 * followed to its end.
 */
function sessionRead() {
  var about = chat.session, run = about && about.run, routine = about && about.routine;
  if (typeof sessionIsAsked === "function" && sessionIsAsked()) return sessionAskedRead();
  if (!run || !routine) return false;
  sessionReadsAlone();
  var id = chat.agentId, request = ++chat.request, key = chatTarget();
  chat.loading = id; chat.readFailed = "";
  var query = "slug=" + encodeURIComponent(routine.slug || "") + "&boxId=" + encodeURIComponent(routine.boxId || "") + "&run=" + encodeURIComponent(run.run);
  getJson("/api/schedules/runs/process?" + query).then(function (got) {
    if (request !== chat.request || key !== chatTarget()) return;
    chat.entries = got.entries || []; chat.unread = [];
    if (got.run) about.run = got.run;
    about.elsewhere = !!got.elsewhere; about.inferred = !!got.inferred; about.coverage = got.coverage || ""; about.brief = got.brief || "";
    chat.loadedFor = id; chat.loading = "";
    if (next.view === "chat") render();
  }, function (error) {
    if (request !== chat.request || key !== chatTarget()) return;
    chat.loading = ""; chat.readFailed = chatTarget(); failed(error);
    if (next.view === "chat") render();
  });
  // What the results ledger holds of this run is its own read, said as it stands over the thread (next-run-ui.ts).
  var still = function () { return chat.session === about && key === chatTarget(); };
  pageRead(about, "delivered", function () { return getJson("/api/schedules/results?" + query + "&limit=1").then(function (held) { return (held.results || [])[0] || null; }); }, still, function () { if (next.view === "chat") render(); });
  return true;
}

/**
 * Reads a teammate's work on a request as it was done: every entry, not folded as "work nobody here asked for", which is
 * what a conversation's page makes of a teammate's request and is all this conversation holds.
 */
function sessionAskedRead() {
  sessionReadsAlone();
  var id = chat.agentId, request = ++chat.request, key = chatTarget();
  chat.loading = id; chat.readFailed = "";
  getJson("/api/transcript?agent=" + encodeURIComponent(id) + "&conversation=" + encodeURIComponent(chat.conversation) + (chat.tail ? "&tail=" + chat.tail : "")).then(function (got) {
    if (request !== chat.request || key !== chatTarget()) return;
    chat.entries = Array.isArray(got) ? got : got.entries || []; chat.unread = [];
    chat.loadedFor = id; chat.loading = "";
    if (next.view === "chat") render();
  }, function (error) {
    if (request !== chat.request || key !== chatTarget()) return;
    chat.loading = ""; chat.readFailed = chatTarget(); failed(error);
    if (next.view === "chat") render();
  });
  return true;
}

/**
 * Whether an event of this conversation is not this page's to draw: the page shows one earlier run, and what happens in
 * the conversation now is a later one's.
 */
function sessionPast() {
  var about = chat.session, run = about && about.run;
  return !!run && !(typeof nextRunKind === "function" && nextRunKind(run.outcome) === "running");
}

/**
 * A file named in a folded step opens in Files, as one named in a message does. A file that was read is named whole, as
 * code (drawEntries, fold), so its path is one thing to press however long it is or whatever spaces it holds.
 */
function foldLinks(list) {
  var agent = next.agents[chat.agentId];
  if (agent && agent.boxId && typeof linkifyWorkspacePaths === "function") linkifyWorkspacePaths(list, agent.boxId);
}

/** The session in the address, so a reload stays in it: the conversation, and for one run its task and its id. */
function sessionAddress(url) {
  var about = chat.session || {};
  if (sessionIsMain()) return;
  url.searchParams.set("session", chat.conversation);
  if (about.run && about.routine) { url.searchParams.set("routine", about.routine.slug || ""); url.searchParams.set("box", about.routine.boxId || ""); url.searchParams.set("run", about.run.run); }
  if (about.askedBy) { url.searchParams.set("asker", about.askedBy.agentId); url.searchParams.set("askerTalk", about.askedBy.conversation); }
}
function sessionFromAddress() {
  var params = new URLSearchParams(location.search), session = params.get("session"), run = params.get("run");
  if (!session || session === "main") return;
  chat.conversation = session;
  chat.session = run && params.get("routine") ? { routine: { slug: params.get("routine"), boxId: params.get("box") || "" }, run: { run: run } }
    : params.get("asker") ? { askedBy: { agentId: params.get("asker"), conversation: params.get("askerTalk") || "main", name: "" } } : null;
}
`;
