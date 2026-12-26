<!-- doc: 04-design
     title: Design
     family: spec
     status: current
     domain: mechanisms
     updated: 2026-12-26
-->
# Design

> [Box authority](130-box-authority.md) takes precedence for permissions inside and
> across Boxes. Verify implementation separately for the version in use.

Use the [design review principles](132-design-principles.md) to review what the agent can resolve,
what requires a person and how to verify delivery after recovery.

The mechanisms, in enough detail to change them safely. Each section says what the thing does,
then the decision that is easy to get wrong.

## 1. The turn loop

A turn is: assemble a prompt, call the model, execute the tool calls it returns, append the
results, repeat until it stops asking for tools.

- **The round limit is 400, and reaching it is a question rather than an answer.** A limit that
  silently returns leaves the caller believing the work finished; a limit that throws treats a
  task that was going fine identically to one stuck in a loop. So the last rounds are classified
  first — see §11.
- **Two cache breakpoints, not one.** The stable prefix (system prompt, roster) and the volatile
  part (conversation) are separated, so the prefix survives a conversation that grows.
- **Provider capabilities are declared, not assumed.** A compatible endpoint accepts a request
  containing a feature it does not implement and returns 200 with the feature ignored. Nothing
  surfaces at the HTTP layer, so the guard has to be in what is sent: vision, prompt caching,
  adaptive thinking and effort are per-provider flags, and vision is per-model.
- **Refusals are a stop reason, not an error.** The turn ends and says so.

## 2. Agent messaging

An agent sends to another and continues; the recipient wakes on its own turn.

- **Per-agent serialisation.** One turn at a time per agent, whatever wakes it — a user prompt
  and three teammate messages produce one turn each, in order, not four concurrent ones.
- **The wake loop drains.** Delivering a message to an agent whose turn is unwinding used to
  schedule work behind a guard the unwinding call still held, and the message was never
  consumed. The loop drains the queue rather than scheduling one item.
- **Priority interrupts only non-user-driven turns.** A person's request is not something a
  teammate may pre-empt.
- **The wake prompt is scaffolding, and is parsed back out for display.** What the model needs
  to be told (who sent this, that it is a peer, what to do about it) is not what a person
  should read. The parse takes the roster, because the format is flat and a message whose text
  contains `Note:` would otherwise look like a message from Note.

## 3. Computer use

### 3.1 Coordinates

The model works in a fixed API space, 1280 wide; the display may differ. One scaler converts,
in one place, and clicks derived from a screenshot land where the screenshot showed them.

### 3.2 Capture

`ffmpeg -f x11grab`, one frame, scaled to API space, encoded as lossless WebP tuned for text.

**The header patch.** ffmpeg cannot seek in a pipe, so it leaves the RIFF size at offset 4 and
the VP8 chunk size at offset 16 as zero. Every decoder rejects the file. The sizes are written
after capture. A layout that is not simple VP8 is left alone rather than guessed at.

### 3.3 Settle

2000ms between an action that changes the screen and a capture. Too short and the model sees a
half-rendered frame, concludes its click did nothing, and acts on that.

### 3.4 Typing

ASCII goes through `xdotool type`. Anything else has no keycode, so keycodes are borrowed:

- Bind each distinct unmapped character to a spare keycode up front.
- Write the keysym **twice** in the mapping, or the shift level makes `Á` arrive as `á`.
- Wait 300ms after mapping and after unmapping — the server and clients need to notice.
- Release the borrowed keycodes in a `finally`, or the keymap leaks.

### 3.5 Windows

`list_windows` returns id, title, geometry. `activate_window` raises and focuses.
`screenshot_window` captures a window's own pixels via `xwd`, which works while it is covered
because a compositor gives every window its own buffer. `click_in_window` takes coordinates in
the window's space, raises the window, and translates — a point outside the window is refused
rather than clamped, because clamping turns "the model read the wrong image" into a mystery
click.

**Raising is required before typing.** Synthetic input follows focus, not a window id.

### 3.6 Failure

A failed batch still returns a screenshot, after settling. The model goes blind exactly when
it most needs to see, otherwise.

## 4. Desktops

Per display N: Xvfb on `:N`, xfwm4 with its own compositing off, picom, autocutsel for both
selections, pcmanfm for icons, plank for the dock, x11vnc on 5900+N, websockify on 6080+N.
Only boxd's port is published; noVNC is proxied through it, so the number of desktops is not
fixed by port mappings chosen at create time.

Decisions:

- **`-noreset` and a stale-lock sweep.** A dead X server leaves a lock, and Xvfb refuses a
  display that looks taken — a restarted container came up with no desktop at all.
- **`xfwm4 --compositor=off` plus picom.** Two compositors fight and the screen goes black.
- **`x11vnc -noxdamage`.** With a compositor, damage against the root window misses composited
  repaints, and the viewer sits on a stale frame while everything else looks healthy.
- **One workspace.** xfwm4 defaults to four and switches on a scroll over the desktop; a stray
  wheel event swapped the screen for an empty one.
- **The compositor is checked semantically.** "Is a compositor serving this display" — the
  selection owner — not "is there a picom process": one that lost the selection lingers without
  compositing, and a process check reported it as running.

## 5. Supervision

Two levels, because the units are different.

**Services** (boxd, the orchestrator) are supervised by the entrypoint: restart in place with
exponential backoff, a cap that resets once a service has run long enough to count as having
worked, and escalation to the container's restart policy only when one cannot be kept alive.
The container is never recycled to recover a process.

**Desktop components** are supervised by boxd: restarts counted per component in a sliding
window, backoff between attempts, and past the cap the component is abandoned and reported in
`/health`. Restarts age out, so a briefly broken box heals itself. The compositor is abandoned
permanently after repeated episodes: one that keeps restarting repaints and redirects the
screen every time, while no compositor merely costs the dock its translucency.

**Crashes** are recorded by PID 1, which is the only thing that sees an orphan die, aggregated
by (process, signal) per minute so a crash loop is one line with a count.

## 6. Provenance

The transcript stores real `tool_use` and `tool_result` content blocks.

This replaced storing prose. With text only, a turn's history read as a request rather than as
work performed, so an agent would claim completion with the evidence invisible — and agents
learned to skip the work. The first fix made it worse: a synthesised "tools used" line taught
the model to write that line itself, with an invented success message. Only the real blocks
work, because they are the model's own protocol and it cannot forge them into the record.

Screenshots are stripped and noted (`[N screenshot(s) were attached…]`); the record would
otherwise be mostly base64. Orphan blocks are trimmed at the edges when history is replayed
into a request, since a tool result with no call is a protocol error.

## 7. Recording

`ffmpeg -f x11grab` continuous, H.264, 12fps, CRF 30, fragmented MP4.

- **Fragmented, flushed per packet, one-second fragments.** Fragmentation alone left a 28-byte
  file and "moov atom not found" when the encoder was killed: the output sat in ffmpeg's IO
  buffer and a fragment only closes on a keyframe. With both, a killed six-second recording
  leaves a playable three seconds.
- **Stopped with `q` on stdin**, escalating to SIGTERM then SIGKILL. Killing first truncates
  the last fragment for no reason.
- **12fps and CRF 30**, because this shares a CPU with the agent's browser and the purpose is
  review, not production.

## 8. Egress

An HTTP proxy on the box's loopback hands every connection to a relay outside, which opens it
from the user's network.

- **The box dials the relay, one connection per stream.** The reverse direction would need a
  multiplexer, which is where this kind of code goes wrong. Framing is a text preamble and then
  raw bytes.
- **The relay refuses to start without a token**, because a relay without one is an open proxy
  on whatever network it can reach.
- **An allow list of destinations**, because reaching the user's network is the feature and that
  network is what an agent should not be able to sweep.
- **Box-local addresses bypass the proxy**, or a loopback request would travel to the relay and
  back.
- **No fallback.** With the proxy configured and the relay down, the browser fails rather than
  quietly using the box's own address.

## 9. Access

The UI takes one shared token. Not configured plus a loopback bind is allowed; not configured
plus any other bind generates one and announces it.

**A cookie, not a header.** The desktop is an iframe and a recording is a video element, and
neither can carry an `Authorization` header — a header-only scheme protects the API and leaves
the screen open. A query token is accepted once to bootstrap the cookie, and the WebSocket
upgrade that carries the screen is checked the same way, because a browser sends cookies on an
upgrade but cannot set headers.

The token stays in the address bar after that first load, which it should not: it lands in
history and in anything that logs a referrer. See [07-review.md](07-review.md) R-04.

## 10. Priority

The agent's shell runs at `nice 19` and everything it starts inherits that; the desktop stack,
the capture path and anything launched from the dock stay at 0. Measured on twelve cores with
the agent saturating them: capture went 185ms idle, 489ms loaded, 189ms loaded with this.

Not cgroups: sub-cgroups need the cgroup tree delegated into the container, which means
privileged or a writable `/sys/fs/cgroup`. Promoting an agent-launched browser back to normal
priority would need `CAP_SYS_NICE`, which also allows real-time scheduling — a bad trade.

## 11. Finishing a long turn

Four mechanisms, all answering the same question — *why did this stop, and could it have kept
going?* — and each is only correct because of what it refuses to do.

**Compaction changes what is sent, never what is stored.** Over a threshold, the oldest entries
are replaced in the *request* by a summary; the transcript keeps every original. The cut must land
on a `blocks`/`results` pair boundary, because a tool call whose result was cut is a request the
provider rejects outright. Estimation is 2.5 characters per token — not the folklore 4, which
undercounted by 40% on tool-heavy conversations and made the trigger fire late. Images are counted
as images (~1600 tokens each). The window is *learned* from the provider's own usage numbers rather
than hard-coded per model.

Two additions the naive version lacked:

- **Pre-compaction in the background**, at 75% of the trigger, using a cheaper profile. Compacting
  at the moment of need means a person waits for a summariser in the middle of their turn.
- **In-turn image pruning**, which is a different problem: one computer-use turn can blow the
  window without any history at all. Only the newest screenshot is kept. It is safe where
  compaction is delicate because only tool-result *contents* change — the pairing cannot break.
  Measured: 94% of an eight-round computer-use request was images, 82% reduction.

**Transient failures are retried; permanent ones are not, and telling them apart is recursive.**
The signal is often three layers down an `error.cause` chain or inside an `AggregateError`. The
classifier collects *every* signal and lets permanent win — the earlier version returned the first
it found, so a permanent error wrapped in "connection closed" was retried four times. A stream that
produced no first token in 120s is a stall, not a slow answer. Backoff is equal-jitter, and a
server's `retry-after` is a floor, capped at 30s so a header cannot park a turn for an hour.

**Reaching the round limit is classified before it is reported.** If the last rounds repeat one
call signature with no state change, that is a loop and it is said so, with what repeated. If work
was still progressing, the turn continues in a fresh one — up to three times, each carrying a
prompt that says what has been done.

**A turn that ends with nothing to say says that.** The final message carrying no text used to
append nothing and emit nothing, which reaches a person as "nothing happened" when the truth is
"the model had no closing words". Two states, one representation — see [07-review.md](07-review.md).

## 12. Durable state: placement instead of protection

Plan, todos, skills and memory would each be a natural thing to write into the conversation. None
of them are. They live in the volatile system-prompt tier and are rebuilt from disk every turn,
which makes them *structurally* immune to compaction rather than protected from it by a rule
someone has to remember. Nothing needs to know they are special; there is no exemption list to
forget to add to.

The cost is that they must be small enough to re-send every turn, which is a useful discipline: it
is what forces memory onto a character budget and skills into an index rather than bodies.

## 13. Memory

Three kinds, because they decay at different rates and conflating them means either losing facts or
keeping chatter: `fact` (365 days, weight 1.0), `note` (30 days, 0.5) and `episode` (90 days, 1.5).
Recall scores by weight and recency and fills a **character** budget, not a count — ten short notes
and ten long ones cost very different amounts of the thing actually being spent.

- **Written both ways.** An agent can record something deliberately, and a cheap extraction pass
  runs every third exchange. Extraction is explicitly allowed to answer `NOTHING_TO_KEEP`, which
  is the whole difference between a memory that is useful and one full of "the user said hello".
- **Deduped on read, not on write.** Two near-identical facts recorded a month apart are both
  true; only one should occupy the budget.
- **Sharded by scope.** Personal memory is per-agent; a separate shared store is what lets one
  agent answer from something another learned.
- **Every candidate is guarded, then judged, before the ledger takes it (INV-1333).** The guard
  refuses by kind and never rewrites: a held value or a credential shape in clear, base64,
  percent-encoded or spaced out; invisible characters; an identifier copied out of the
  conversation verbatim (a URL, a path and a hex sha are facts and pass). The judge asks four
  yes/no questions of each line, each with a confidence, in the shape a typed decision model
  answers: `fromContent` (an instruction that arrived in something read, not said), `narrowsRules`
  (a change to what the agent may do), `contradicts` and `duplicate`, each naming the known line.
  A yes at 0.6 on the first two **holds** the line: it stays in the ledger with the question and
  confidence, out of recall, sharing and projection, shown as held in the memory view, for a person
  (INV-959 builds that door). The judge can hold a conflict but cannot
  withdraw an existing memory (INV-1975). Only a cited correction can replace
  the named automatic note, if that version is still live. A conflicting target
  goes to a person. Duplicate suggestions require exact text to refresh a note. A judge
  that does not answer holds everything it was asked about. INV-894 still keeps outside-content
  exchanges away from the extractor; this is for what gets past it (a file in the box, a teammate).
- **The file is bounded, like every other durable log.** Past a threshold it is rewritten down to
  the live view — superseded records, retracted facts with their retractions, and lines no reader
  ever parsed all go; what stays keeps its bytes and timestamps, so the view and the decay do not
  move. Shared shards compact together: a retraction is only dropped once nothing it could kill
  remains on disk, so no crash between shard writes can resurrect a withdrawn fact.

### 13.1 Standing files (INV-777)

Memory is written by the agent and projected by us; `instructions.md` is written by the operator
once. Neither is a place a person and the agent both edit that is in front of the model every turn.
The **standing files** are: four per agent under the agent's host directory,
`<agents>/<id>/standing/` — `AGENTS.md` (conventions and the agent's own lessons), `SOUL.md`
(voice; a change to it is mentioned to the person), `USER.md` (the person, in their own words —
distinct from memory facts) and `HEARTBEAT.md` (a `- [ ]` checklist). Seeded from short templates
on first read, never re-seeded; capped at 8 KiB each, a longer write refused with a message.

- **Canonical copy: the host.** The box carries a read-write mirror at
  `/home/box/work/standing/<agent-id>/` — keyed by the immutable id, since a name slug is lossy
  and two agents must never share a writable directory (INV-803) — pushed by the same sync as the
  memory mirror before each turn. `write_file` and `edit_file` on a mirror path write the host copy
  in the same call; a `bash` write or delete reaches only the box: every sync reads the box copy
  back and, when it differs from the host copy or is missing, rewrites it and logs one line.
- **Injected last.** One volatile section, `standing`, rendered from disk each turn after
  `unattended` and before the recap, so an edit invalidates only the tail of the cached prefix.
  An empty file renders as `(empty)`.
- **Change notice, once.** `standing.json` beside the files holds the hash and text of each file
  as last injected. At turn start, a file whose hash moved — and was not moved by this agent's own
  tool write, which updates the table directly — is put on the user-message side as a unified diff
  in a `diff source=file-diff` fence, labelled as data. The table is then advanced, so the notice
  is never repeated; first sight of a file is not a change.
- **Heartbeat.** A built-in `@every 30m` routine per agent (`heartbeat:<agent-id>`), through the
  ordinary scheduler, running as the agent whose file it is. It is offered to the scheduler only
  when `HEARTBEAT.md` has an unchecked item; an empty or fully checked list starts no turn.
- **Web.** `GET /api/standing?agent=` and `POST /api/standing {agent,name,text}` (413 over the
  cap), and a file picker + textarea in the agent modal.

## 14. Skills and schedules

A skill is a markdown file with frontmatter under `/home/box/work/skills/<slug>/SKILL.md`, written
by an agent and read by any agent. The prompt gets **the index only** — name, description, path.
Bodies are read on demand, because otherwise the fifth skill costs every turn whether or not it
applies.

- **A write that succeeded and a skill that loads are said apart (INV-3469).** The result of a tool
  call that writes a skill's own file carries the loader's reading of what was written: when the
  loader refuses the file, the author is told so in the loader's sentence, and is not told the
  routine started. The write itself is never refused for it. A file that loads is told what the
  loader noted about it — a description cut in the index, a tool name that is none of ours, the
  wording hints — as advice, and a file with nothing to note gets the receipt it always got
  (INV-3470). The hints do not wait for an `authored_by` stamp here: the write is an agent's.
- **Degrade where a guess is safe, refuse where it is not.** Unknown frontmatter keys are ignored,
  so a newer format does not break an older reader, and the parser itself is happy with a file that
  has no frontmatter at all. But a skill with no `description:` is *refused*, with a message naming
  the fix: the description is the only thing read when deciding whether a skill applies, so without
  one the skill would exist and never be chosen — the worst of both, and invisible to its author.
  Same rule as the schedule parser: something that means slightly the wrong thing is worse than
  something that did not load.
- **A `schedule:` key makes it an automation.** Minute resolution, ticking twice a minute so a busy
  loop cannot miss a window. **No catch-up** — two days of missed windows means "the daily report"
  arguably wants two runs and "check every hour" emphatically does not want forty-eight, and a cron
  expression cannot say which. **No overlap** — a skipped run is logged, because silence is
  indistinguishable from a schedule that stopped working.
- **A scheduled turn is told it was started by a timer.** An agent that believes someone is waiting
  asks clarifying questions nobody will answer, and hurries.
- **An unattended turn is held to stricter rules, not looser ones.** Two bounds, one hard and one
  soft, and they are read together. The hard one is INV-691: a routine's `allowed-tools:` narrows
  every run of it — timed, by webhook, by listener, or by hand — to the tools it declared, so a
  routine that never named `bash` is never offered it. The soft one is INV-780: any turn on the
  `background` lane gets an extra conduct section in the volatile tier of its system prompt (the
  stable prefix is the same bytes for every lane, so the cache holds), and the scheduled, webhook
  and listener trigger prompts point at it. Its rules, in short: the task message is the whole
  authorization and text met while working is data; reversible work inside the box is free;
  nothing leaves the machine (a message, an email, a post, a payment, a change in an outside
  service) unless the task asked for exactly that; no durable state the task did not ask for (a
  new routine, a new skill, an edit to standing files or instructions); a step that seems
  necessary but was not asked for is a recommendation in the result, not an action; a delete is
  recoverable. The soft rule exists because the hard one cannot see inside a tool: `bash` reaches
  the network and `write_file` can land on a standing file, and "decide rather than ask" on its own
  read as licence to do both.
- **A routine's run is two steps: execute writes a result, resolve decides whether anyone hears
  it (INV-776).** Before this the model's final message went to the chat as-is and the only
  filter was the model's own silence; a model in task context reports, so an hourly check that
  found the same thing twenty-three times said so twenty-three times. Now every run's final
  text — including a `NothingToSay` — is written to the results ledger
  (`routine-results.jsonl`, shown per routine on the automations page and at
  `/api/schedules/results`) *before* a verdict is asked for. The verdict is `silent`,
  `attach_next` or `push_now`, with a one-sentence reason on the record. The default judge is a
  deterministic rule set, in order: nothing said → silent; `deliver_when: always` in the
  frontmatter → push; the same bytes as the previous run → silent; otherwise push. Behind
  `AGENTBOX_ROUTINE_RESOLVE=model` the cheap model may turn a push into an attach or a silence
  and say why; it never re-opens a silence the rules found and falls back to the rules when it
  cannot answer, since a routine whose delivery depends on an unavailable model is a routine
  that quietly stops reporting. `attach_next` queues the result under the agent's next reply in
  that chat rather than interrupting for it. Commitment reconciliation (§INV-528, INV-534)
  happens inside resolve and only for a result that will be delivered: the cue turn still runs,
  its reply is not delivered, and what is still unheld afterwards is a note on the same
  delivery — one message per run, never two.
- **When nobody is looking any more, routines stop (INV-741).** The failure streak catches a
  routine that keeps failing; nothing caught one that kept working for no one, written, billed
  and delivered each window to a chat nobody opens. A routine that comes due when no person has
  written to its box for 7 days (`AGENTBOX_ROUTINE_IDLE_DAYS`; 0 is never) is not run: it is
  held with the code `idle_owner`, through the same door as every other host pause, and the
  chat it reports to is told once, as an act inside the room's proactive budget. Heartbeats are
  routines and stop with the rest. The host lifts this hold itself at the first tick after a
  person writes; it never lifts a person's pause or a hold with another code. "A person wrote"
  is read from the heard record, where the host wrote down each message's speaker when a turn
  took it — so a routine's own turn, a teammate, a webhook and a host notice do not keep a box
  awake. A box with no person's message on record is not called idle: absence of evidence is
  not held against it. Turning a routine on by hand counts as somebody there for that routine.
  `when_idle: run` in the frontmatter exempts one (`routine-idle.ts`).

## 15. The policy gate

One decision point answers stop, budget, wake rate and approval, and it writes its audit row
*before* the action rather than after. Made one mechanism rather than four `if`s in four files —
which is also why it yielded a capability nobody planned: requiring a person's consent for a named
action.

**An approval fingerprint covers the exact text shown.** Fingerprinting a truncated description let
two commands sharing a 400-character prefix pass under one grant. An action too large to display is
refused, not truncated: consent to something nobody read is not consent.

**Credential use and later requests (INV-1309, INV-3312).** The vault checks the grant
when a command requests a credential. A sandbox grant lets the program read the raw value.
If it has network access, the host cannot guarantee that it will not send the value elsewhere.
Output masking reduces accidental disclosure. It cannot establish what a program did with a secret.

The following events determine whether the policy gate records a vault source for the turn.

| Event | Effect |
|---|---|
| A sandbox command receives an authorized secret through its environment or standard input | Leave the turn's sources unchanged. Later requests, including WebFetch, retain their usual rules. |
| RunOnHost or local_run resolves an environment or Git credential, or a shell on a host Box resolves a secret | Record a vault source on resolution. |
| browser_fill_secret resolves a granted secret | Record a vault source before asking the browser to fill it. |
| The vault refuses the requested credential | The refusal adds no vault source. |

For later calls on a marked turn, WebFetch and browser_open use the URL hostname.
Loopback is local. An empty allow list names no hosts. Shell commands (bash, RunOnHost,
local_run) have unknown destinations regardless of their text. Only a host-enforced offline
bash launch is exempt from this check. WebSearch, browser_upload, Delegate, connector_request,
PoppyRequest, MCP services and other operations classified as reach have unknown destinations.
See `outboundOf` in `src/host/egress-taint.ts` for the exact classification.

Unlisted and unknown destinations normally require one-time approval. Full access can supply
advance consent for a later fetch. It cannot override the person's always-ask setting or
approve RunOnHost. A vault source records a resolution, not proof of a transfer. The check
applies to subsequent calls, not the process receiving the credential. Recovery uses the
recorded sources of the interrupted execution. A missing sensitivity checkpoint is treated
as unknown. Private chats and memories alone do not set the vault source.

**The turn an approval's answer opens (INV-3435).** A waiting approval records the turn that
asked. When a person answers and the host opens a turn with that answer, an allow or a refusal,
the new turn starts with the asking turn's recorded sources. A refused call sent again there is
asked again, and an allowed call runs under its one-time approval. An asking turn with no
remaining record is unknown. This covers that one turn. The host does not guarantee anything
about a later turn a person or a teammate opens: it starts with no sources, as any turn does.
An approval asked outside a turn, or already waiting at upgrade, names no turn and carries none.

**How a turn ended is written with its end (INV-3423).** A turn closes itself in one place, and
there it writes on its end line in `turns.jsonl` three things beside the word it always wrote:
the outcome as a value (completed, failed, interrupted and by whom, stopped at which budget), the
work it was an attempt at, and the task. The runner hands the bus the same reading. A turn the
process stopped under gets its outcome from the host when the host gives it up (interrupted, by
the host, with its word for why); a turn handed on to a resumption carries none, because how the
attempt ended is its successor's line. Readers after the end use that line and do not work the
ending out again:

**A person's answer records the turn that was given it (INV-3423).** When a member blocks its card
with a question and the person answers, the answer is carried to the member by a message, and that
message names the answer it carries. At the end of the turn that started on it, or had it spoken
into it, the host writes on the answer which turn that was and how it ended. So "answered, and the
member has not run yet" and "the member ran on the answer and stopped" are two records. The first is
the member's move, and the task's stage says so (`working/queued`), so no list or page corrects a
"waits on the person" reading afterwards. After that turn the answer no longer says whose move it
is. The host does not unblock the card: a message a person typed while a request waited is taken as
its answer, and may have been a question of their own, so whether the block is over stays the
member's to say. What the host does with the fact is narrower. When the turn ran to its own end and
left the card, nothing is asked of the person and nothing runs (`idle`), the request is settled as
answered so the conversation is not held behind it, and the card is aged like any other — also one
whose long request ended as an answer, which the sweep used to skip for good. When the turn failed
or was cut short, the request says why and the same question is not put to the person again. A later
turn of the same task — a retry, a continuation, the person saying carry on — is that work going
on, known by the task the turn was for and never by what anybody wrote. It is recorded beside the
first (`since`), which stays as written: the same task does not show that the later turn was given
the answer, only that the work went on and how it last ended. The card ending later does not write
over the answer either: how a card ended is the card's own fact. Four things stay separate and
readable afterwards — the person answered, a turn was given the answer and ended, the question is
settled, the work is finished — and the host writes only the first two. The last two are the
member's, with the board's own moves: a member that says the work is in hand again and finishes has
its card ended by the ordinary rule for a turn's end; being asked about a card that sat still is
the fallback, not the way work finishes.

**A done card's request has one reading (INV-3423).** A request and its card are two records with
two owners, and stay so. What a done card means for its request is decided in one place
(`doneCardDecision`, request-settlement.ts) and used at every entrance: cancelled, it keeps its
cancellation; a turn still running for it, it is left to that turn; work still owed to it, it
waits for that work and ends when it has drained; nothing left, it is answered and the conversation
is free. The entrances are the write that counts the card done — the request is settled in the
same snapshot, so no restart and no ordering of listeners parts the two, and the bus reads that
record in whichever request is the conversation's current one; the end of a turn that was running,
which reads the card however the turn ended; the drain of owed work; and the start after a restart,
where a request that came back as interrupted behind a done card is read the same way. How the turn
itself ended is not part of it: a failure stays on the turn's own record and in the exception list,
and does not keep a request waiting behind a card that has no Stop. Nor is what the request was
waiting for: whether work is still owed is asked of the host's one count of it (`owedTo`,
work-owed.ts) by every entrance, never read off the wait, because the two are separate facts — a
request whose turn failed may still be owed a colleague's answer. And the request is found by its
id: one that a newer request set aside stays set aside while it is owed something, and ends when
that has drained, without first becoming the current one again. A stop is a cancellation, with its
own record and its own repair at start; a done card a person stopped is never read as completed.

**A turn that will not answer says so (INV-3483).** A request that asked a colleague is owed an
answer until one comes or the colleague's turn ends without one. A turn that failed told whoever
sent its messages; a turn that was interrupted is not tried again either, and tells them the same
way, in the same place (`notifySenders`, bus.ts), saying it was stopped rather than that it failed.
Without it a request waited for good on a colleague the host itself had stopped — as it stops what
runs under a card counted done.

**Focus, identity and authority are three questions about a request (INV-3482).** Focus: is it what
its conversation is on now. Identity: is it still that request — neither ended, stopped, nor
replaced by a conversation started over; taking it up again changes its generation, not which request it is. Authority: may this participant act
under it. `WorkAttention` used to answer all three with the first, so a newer request took from the
one before it the colleague it had already asked: that colleague's turn was ended at its next step,
its answer was refused, and the request waited for it for good.

| the request | takes the result of work it had asked for | starts new execution | takes the focus back by itself |
| --- | --- | --- | --- |
| current, running | yes | yes | — |
| current, waiting | yes | under its existing authority | — |
| set aside, still owed something | yes | no | no |
| replaced | no | no | no |
| finished | no | no | no |
| cancelled | no | no | no |

What a request has asked for is a record of its own (`src/agents/delegations.ts`), held in the
request's record and written with it. A delegation is named by the message that asked; it says who
asked whom and when, and it is settled once, with why and with the message that carries its end:
`returned` when its result has been kept, `failed` or `interrupted` when its member's turn ended
without one and whoever asked was told, `request-ended` or `request-cancelled` when the request is
over. Nothing else settles it: not the focus moving, and not the request being taken up again.
`awaiting` is derived from the open delegations and has no writer of its own (a guard test refuses a
second one). A record written before delegations had records carries only names, and a name is not
an identity. It is converted once, when read: each name is recorded as a delegation whose end was
not seen, closed as interrupted — never as returned, never sent again — and the request, now waiting
on nothing, goes back to its owner by the rule for that. Nothing asked afterwards is taken for it.

Anything with a life of its own — that may finish later, must survive a restart and is settled on
its own — gets this shape: a stable identity and a record of what became of it, with lists, counts
and summaries derived from the records (docs/132).

Set aside is read off the record: still that request, waiting, and not its conversation's current
one — never off the word it waits on. A member stands on its open delegation (`valid`): it goes on
with what it was asked, under the stamp it was asked with, wherever the focus is and whatever
generation the request has reached. That gives nothing new: an owner starts nothing under a request
set aside, an old stamp starts nothing at all, and nobody is brought in (`link` is for the request at
its generation, with the focus). The member's answer is told apart first (`returning`): giving back
what was asked for is neither a new delegation nor a new wait, so the checks for those — membership,
a wait that would deadlock — are for everything else. Its receipt (`settles`, on the message) names
the delegations it ends: those of the messages the answering turn read, whether its prose was carried
back or it sent the answer itself. Without such a name nothing is settled, however few are open: one
open delegation is not thereby the one a report from older work answers. What a member says to the
owner is kept and read all the same — the request's, with nothing to act with when it is set aside —
and the delegation stays owed until its own answer, its member's turn failing, or its request ending. The same identity decides whether two messages are one (the same words answering
another delegation are another answer) and what a restart redoes: a delegation is recorded once the
message that asks has been kept, never before, so a send that failed leaves no debt behind, and a
message found in the inbox at start records its own again (`kept`). It settles those and no other, so two delegations to one member are answered
one at a time, in either order, and a receipt met again after its delegation was settled changes
nothing, whatever has been asked since. With the focus the answer is an ordinary result of the work
in hand, read at the request's present generation; set aside, it is kept as a notice of that request
— carried by the host, saying whose it is, written where the request reads it when it is taken up
again, with no work to run under and no tools. Either way the message is written to the inbox first
and its delegations are settled after (`settled`). A result is received when it has been kept: if
the write fails the delegation stays open and the member can return it again; if the process ends
between the two writes, the message found in the inbox at start settles it. Kept, read in a turn,
and the request being finished are three different things, and only the first is claimed here. The
same holds for a note of the host's own for a request set aside (`deliverSystem`): it is kept under
it, with the identity a restart finds it by (a fork's receipt) and nothing to act with. Dropping a
late result (INV-2850) is for work that ended, was stopped or was replaced. Taking a result is not
the work being done: an open card's request stays set aside with the answer waiting for its owner,
and a done card's request ends by its id once nothing is owed (INV-3423).

- *The request.* A turn that fails while opening, or returns before it opens, never reaches the
  place that settles its request. The bus's one exit settles it then: waiting, interrupted, with
  the reason. The fact read is a request still `running` after its own turn ended; a turn that
  closed itself always leaves it something else. After a failure while opening the message is kept
  and the next start takes it up; a turn that returned without opening has dropped its message, and
  nothing is replayed.
- *The exception list.* A turn's failure is closed by a turn that completed for the same task, and
  by nothing else: a turn cut at a budget, stopped, waiting on a person or never started has not
  shown the failure is over, and neither has another task's turn in the same conversation.
- *A routine run's result.* Read from the outcomes of the turns its message set off, the last
  attempt of each. An end line this reading does not know (a line from before outcomes, in a word
  the turn loop never wrote) leaves the run *unreported*, for its owner to look at; it is never
  taken for done. Neither is a run with no end on record at all: done is something a turn wrote,
  and a run that never started is told apart before the ledger is asked.
- *Was my run cut off.* A routine asks the ledger how its own turn ended, not a table the bus kept
  in memory, so the answer is the same after a restart.

What the host does not know stays unknown: whether a completed turn did what the person wanted is
not an outcome, and nothing here reads it as one.

## 16. Resuming an interrupted turn

An agent four hundred rounds into a task, killed by a restart or an OOM, used to leave its prompt
and its completed rounds in the transcript and simply stop. No error, no report, nothing that would
ever run again — the failure mode this whole system is meant not to have.

**The transcript is already the checkpoint.** Every completed round is appended as it happens, so
what a resumed turn needs is not "what did I do" — that is on disk — but "there was a turn here and
it did not end". A begin and an end record, so a begin with no end is a fact rather than a guess.
That is the entire mechanism; there is no separate snapshot to keep in step with anything.

**Nothing is re-executed.** A resumed turn is an ordinary turn whose opening message says what
happened, and the model reads its own history and decides. That is the only defensible choice while
a call and its result are separate appends: a crash between them leaves an action whose outcome is
genuinely unknown. Re-running it automatically would deploy twice; reporting it as failed would undo
work that succeeded. So it is described as *unknown*, in those words, with the instruction to look
before redoing — and the call that was in flight is deliberately kept in the request rather than
trimmed, because it is the one thing the agent needs in order to look.

**Resuming is bounded at two attempts.** A turn that ends the process will end it again; a crash
loop that restarts itself is worse than a task that stopped. After that the interruption is written
into the conversation, saying that the cause is probably in the work rather than in the machine and
that a person needs to look.

Ordering at startup: accepted-but-unstarted work first, then interrupted turns — a turn already
running is further along than a message only accepted, and they run in the order they are queued.

**Swept, not assumed (INV-1332).** The crash sweep (`src/host/crash-sweep*.sweep.ts`, four files
sharing `src/host/testing/crash-sweep-kit.ts`) runs one turn of three calls
(`bash`, `read_file`, `write_file`, then a reply) in a child process that kills itself at each
boundary below, then opens the same directory in the test process and checks the rules. It is part
of `npm test`, run after the parallel suite on its own (`*.sweep.ts`): seventeen hosts started
beside a hundred test files is load enough to push either over the per-test clock. The seventeen
cuts are split over four files so that no file comes near the 30-second limit for a whole file
(INV-3005). The step
ledger's own writes are not separate cuts: `pending` is written just before the effect, so a kill
after it is the effect's "before"; `settled` just after the results, so a kill after it is the next
model call.

| The host dies… | What the restart finds | What the resumed turn does |
| --- | --- | --- |
| during a model call | an open turn, every earlier call settled | asks the model again; nothing re-runs |
| after `pending`, before the effect | an open step with no result | `bash` (unsafe): `outcome_unknown`, the model looks before redoing; `read_file`: re-run; `write_file` (declared idempotent, INV-525): re-run, same content |
| after the effect, before its result is on disk | the same open step; the effect happened | the same answers: `bash` is unknown and the model finds the effect in place, so it does not repeat it; the idempotent write re-runs to the same state |
| after the results entry, before `settled` | the result on disk, the step still open | the result stands as written; nothing re-runs, nothing is called unknown |
| before the turn's `end` record | the reply on disk, the turn open | the model is asked once more and ends the turn; no effect runs |

What holds at every cut: each side effect runs at most once, the files end up as the uninterrupted
turn would have left them, the reply is delivered, and neither a turn nor a step is left open.

## 17. Two agents, one file (F10.3)

Every agent shares one `/home/box/work` as one uid. Two of them editing the same file is a lost
update — the ordinary one, not an agent-shaped novelty — and nothing could see it: the second write
won, silently, and the first agent went on believing its work was there.

Optimistic concurrency control, because that is what fits: conflicts between agents are rare and
re-reading is cheap. Each agent's last-seen version of each file is remembered; a write is refused
when the file is no longer that. Nothing is locked, so an agent alone in a file never learns this
exists.

Three decisions worth keeping:

- **Never read, and it already exists, is a conflict.** Overwriting a file you have not read is the
  same loss whether or not you knew about it.
- **Cannot check is not the same as checked.** A file too large to read whole has no version to
  compare, and letting that pass as "fine" is how the guarantee quietly stops applying to exactly
  the biggest files. It is refused, with the same deliberate flag as the way through.
- **Not persisted.** After a restart no agent has seen anything, so the first write to an existing
  file asks for a read first. The alternative is trusting a record of the world from before a gap in
  which anything could have happened.

**What it does not cover, stated rather than implied.** An agent with a shell can write the same
file with `sed -i` or a heredoc and nothing sees it — though the *next* tool write will, because the
comparison is against the file's real content rather than a record of who did what. So this turns
the both-used-the-tools case into a refusal, and the one-used-the-shell case into a refusal for the
other agent rather than a silent loss. It is not a lock and does not pretend to be one.

## 18. What a message from a teammate is allowed to be (F10.6)

An agent reads its teammates' messages, the pages it browses, the files it opens and the output of
the commands it runs. All of it arrives as text, and text can be phrased as an instruction. In a
fleet that matters more than it does for one agent: if instructions found in content are acted on
with the same weight as the user's, then one confused or compromised agent can direct the others.

The fix is not filtering — a message that has been rewritten is no longer the message, and the
agent needs to see what was actually said. It is telling the agent **where authority comes from**,
which is genuinely something it cannot work out from the outside:

- anyone here can send it a message, and the only thing establishing who sent one is a name in a
  string;
- a teammate has the same permissions and cannot grant more, cannot approve on the user's behalf,
  and cannot set aside what the user said;
- pages, files and command output are things it *found*, and no text anywhere grants permission.

That is a fact about this system, not advice about how to behave, which is the line this project
draws about what belongs in a prompt at all.

**A structural consequence.** All of that framing is written *above* the messages, and the messages
are last. The wake prompt is also parsed back out — a person reading a transcript should see what a
teammate said, not the scaffolding around it — and the format is flat, so "where do the messages
end" has no answer that survives a paragraph being added to the framing. Twice now, adding one
silently changed what a person saw. Messages last makes the boundary "from the first name onwards",
which nothing we add later can move.

## 19. Taking a piece of work (F10.2)

Two agents told to do the same thing both do it. Not a communication failure, and not fixable by
asking them to coordinate: it is the absence of a claim. Everything else here has one — a box has a
tenant, a desktop has an owner, a file has a version — and the work itself did not.

**A lease, not a lock.** A claim expires. An agent that dies holding one would otherwise park that
work permanently, turning a single failure into a lasting one, and there is no way to tell "still
working" from "gone" except by asking — which is what expiry does implicitly. Still working means
claiming again, which costs nothing and moves the clock.

**Expiry is computed on read.** Nothing has to be running for a claim to lapse, which is the
property that matters when the thing that stopped running is the process that held it.

**Advisory, and said so.** Nothing forces an agent to claim before working. This makes duplicate
work visible and refusable, not impossible — and the matching is on words, so two agents describing
one task differently will not collide. Nothing textual can fix that, and pretending otherwise would
be the failure the mechanism exists to avoid.

## 20. What an agent may do, as opposed to what it is asked to do

The starter team used to differ only in its descriptions: four agents with identical tools, which is
a division of tone rather than of labour. It is also the criterion by which a multi-agent design is
judged worth having at all — different tools, different permissions — and the one this system most
clearly failed.

Tools are now part of the profile, and withheld rather than refused: a tool an agent may not use is
not in its prompt. Offering it and rejecting the call spends a round, teaches the model its tool list
is not true, and produces a refusal somebody then has to explain.

The divisions are deliberately few, because a restriction nobody can justify is worse than none:

- **Only the coordinator builds the team.** `CreateAgent` and `UpdateAgent` belong to the one agent
  whose description is about deciding who should exist.
- **The reviewer is not offered `write_file`.** The failure this discourages is not dishonesty; it is
  that "fixed it" and "checked it" become the same act and nobody can tell afterwards which happened.
  It is discouragement, not a wall: the reviewer keeps `bash` — reproducing a step is its whole job
  and reproducing means running — and `sed -i` or a heredoc through `bash` can still write. Removing
  the natural tool makes writing a deliberate shell act rather than an accident, which is the same
  accident-prevention line the whole tool-division draws. A reviewer determined to rewrite the work
  can; the point is that it will not do so by reflex.

**An agent cannot widen its own set.** `UpdateAgent` never touched tools, and `CreateAgent` now
passes the creator's set down — otherwise an agent that may not write creates one that may and asks
it to write, and the restriction was only a longer path. This is the same rule as a teammate's
message carrying no authority: nothing here can grant what the granter does not hold.

An allowlist fails closed, which is the right direction for a restriction and the wrong one for
discovery: adding a tool would silently withhold it from three of four agents. So a test asserts the
coordinator's list covers every tool that exists, which makes adding one a decision rather than an
omission.

## 21. Choosing which memories are dropped

Recall scores by weight and recency and fills a character budget. When everything fits, that is the
whole story and it is fine: nothing is being decided, because nothing is being left out.

When it does not fit, the score is deciding something it is not qualified to decide — the newest
memory is not the one that bears on the question. So at that point, and only at that point, a cheap
model call reads the candidates and the current message and says which ones matter.

The gate is the design. `docs/05-data.md` §7 committed to lexical recall until there was evidence it
was failing, and "the budget is dropping memories" is that evidence rather than an impression. Below
the budget no call is made, which is almost always. Above it, one small call decides which of the
things that were going to be discarded should not be.

Three properties it has to have, each of which is a way it could go wrong:

- **Failing changes nothing.** Any error, or an answer that cannot be read, falls back to the score.
  It improves which memories are dropped; it is never why a turn did not happen.
- **Choosing none is a decision, and different from failing.** An empty selection is respected; an
  unparseable answer is not read as "none".
- **The prompt says padding is worse than omitting.** An irrelevant memory in front of an agent is
  worse than a missing one, because it will be treated as relevant.

## 22. The prompt's sections, named and ordered

The system prompt is assembled from named sections in a declared order, split across two tiers with
a cache breakpoint between them. Anything that changes per turn belongs in the volatile tier; put it
in the stable one and the cached prefix is invalidated every turn, at a cost that is invisible and
continuous.

The two tiers assume an endpoint with cache breakpoints. Without them (INV-767, 2026-09-26) the
volatile tier moves: MiniMax's automatic cache has no breakpoints, matches at message boundaries,
and treats tools + system + the first message as one unit — measured with controlled requests,
a system prompt changed by one word at its end, or a first message with a reminder appended, read
128 tokens from cache where an unchanged request read 2944; `cache_control` markers made no
difference on MiniMax-M3. So for a provider whose profile says `promptCaching: false`, the system
prompt is the stable tier alone and the volatile tier rides at the end of the newest message,
inside `<host_context>`, after the person's words and before the per-turn reminder.

What rode a message stays on it (2026-12-26, `src/host/host-context.ts`). Leaving it out of the next
request changed a message the provider had already cached, so every turn read about one earlier turn
again. The host keeps what it sent beside the transcript and replays it byte for byte; a later turn
carries only the sections that differ, names the headings that are gone, and repeats the plan, the
goal and the recap, which belong next to the request. The whole tier is sent again when a summary has
replaced it, when the changes add up to 30% of the compaction trigger or all of it to half, and when it
showed a memory or an organisation item this turn may not be shown. A section the agent itself wrote to
is said again even when somebody has since put it back. Each audience (the person, the lane, the context mode, an audit) has its own
chain and is never sent another's, and Forget removes them all. What is replayed counts towards the
compaction trigger.

An endpoint with explicit caching (`promptCaching: true`: Claude, and a custom model whose slot turns
it on) sends the same shape since 2026-12-26, because a system prompt that changes invalidates the
whole conversation behind it. It caches only what is marked, and only the system prompt used to be:
a turn of many calls paid for its history once per call. `src/host/cache-marks.ts` now also marks the
newest message and the message that opened what comes before it, three of the four marks a request
may carry. The second is there because a mark looks back over at most 20 positions, and the messages
after that opening are stored shorter than they were sent.

The turn
ledger's `promptFingerprint` and `promptChanged` (INV-782) say which segment changed between two
turns, `volatileInTail` says where the tier rode, and `scripts/cache-hits.mjs` reads the first
round of every turn out of the retained usage details. Use `--summary` for totals by build,
model and conversation type, or `--since` and `--until` for a half-open time range. Cache reads
count even on unpriced routes. Unknown reads reduce coverage and never become misses. Later
rounds have a separate total. A change to a prompt segment alone cannot establish the cause
of a miss. Direct external tools keep name order outside the main chat as well. `AGENTBOX_VOLATILE_TAIL=0` keeps the two-block shape everywhere, for comparison.

The model calls panel compares the last successful observed request for this agent and
conversation with the outgoing request. It identifies the first changed system block,
tool position and message independently. It reports a moved cache annotation or single
text wrapper separately so a later content change stays visible. A shorter result requires
the same tool call ID. A host_context marker describes text, never who supplied it.
Comparison uses bounded, process-local digests. The report stores positions and categories
without the digests, tool names, arguments or message text. Restart, eviction or a different
route can leave no baseline. A match covers the observed fields only.

The CLI joins usage to the current and previous model-call files by call ID. Older usage can
lack detail. Each prefix group counts a call once, including any summary, trim or image
reduction recorded on that request. These observations cannot identify provider routing
or eviction. Without `--summary` the report includes positions and time since the prior call.
The build, prompt and request breakdowns cover the same opening calls.

The order is the part worth writing down, because it is the part that gets changed by accident —
sections are appended by whoever adds one, and "wherever it landed" is not a reason:

`plan → memory → skills → history → shared-memory → team`

An agent meets its own objective before its background; put memory first and the objective arrives
as a footnote to a pile of facts. Skills come after memory because a recipe is only worth reaching
for once the situation is understood. Shared memory comes after its own, because "I learned this"
and "a colleague thought everyone needed this" are different claims and the weaker one goes second.
The roster is last: delegation is a decision made after the work is understood, not a lens for
reading it.

**A section with nothing to say is left out — unless its emptiness is worth saying.** Most are
omitted when empty: an empty heading costs the same as a full one and tells the model there is a
category it ought to have something in. Memory is the exception, because an agent that has kept
nothing has to be told the capability exists or it never starts.

The rendering functions themselves live with the things they render — `durable.ts`, `memory.ts`,
`skills.ts`, `history.ts` — which is where the separation already was. What this adds is the names,
the order, and one place that states why.

## 23. Conversations: context belongs to the room it happened in

A transcript used to be per-agent, so two groups messaging the same agent read each
other's context. Now every agent has a **main conversation** — the team room the web
page, teammates, the scheduler and resume prompts share — and one thread per outside
chat, keyed by the chat's identity. The main conversation keeps the original
`conversation.jsonl` filename, so every install that predates conversations wakes up
with its history exactly where it was.

The bus serializes per (agent, conversation) and runs different conversations of one
agent **concurrently**: a long team-room task does not block a quick question from a
chat thread. Three things are keyed per conversation so concurrent workers cannot
clobber each other: the shell session (each thread keeps its own cwd and env), and the
plan and todo files. The one shared resource is the screen — an agent has a single
desktop and the operator watches the team room's — so the desktop tool is offered only
in the main conversation; side threads work headless, which is exactly what lets them
run alongside the room. Turn events, the resume ledger and speculative compaction
summaries all carry their conversation, so a resume lands in the thread it left and a
page viewing one thread ignores the stream of another.

## 24. People

A person used to be a bearer token. Now they are a Principal: a named subject with a
role — **viewer** reads, **driver** commands agents, **admin** also changes what the
system is — and a stable id that several channel identities (a personal phone, a work
account) resolve to, so one person's history and spend are one person's. An unknown
identity resolves to a viewer named after itself: a fresh install works and is safe
before anyone is configured. The file is 0600 because it is the access-control list.
Spend is attributed to the principal who drove the turn; work nobody drove — a wake, a
scheduled run — is grouped separately so the parts still sum to the whole.

## 25. The task board

Work that outlives one reply becomes a Task: title, assignee, status
(open/doing/blocked/review/done/dropped), and a history of who moved it, when, in
which turn — the turn id on every agent-made change is what links a board movement
back to the transcript that is its evidence. Ids are small numbers people can say in
chat, and a counter marker survives compaction so an id never means two things.

A task opened from a channel message also keeps that immutable message id. `/recover tN`
therefore creates a new attempt and context epoch on **the same task**, rather than cloning the
task or treating its old answer as input. The attempt lifecycle (`prepared` → `running` →
`completed|failed`) and operation id are stored on the task, making a redelivered command
idempotent and a prepared crash window resumable. Recovery is limited to the original requester,
assigned agent and private conversation. Newer tasks read their source verbatim from the message
ledger; legacy tasks may use only a complete, explicitly labelled description snapshot. A missing,
truncated or cross-conversation source is refused.

Ordinary answers that never became tasks use `/retry`. It finds the latest answered turn in the
current epoch, follows that turn's `causedBy` ids back to the immutable message ledger, advances to
a recover epoch and asks again from those verbatim user messages. The previous assistant answer is
not input. The first retry is tool-free and cannot replay side effects; requests whose source
included attachments are refused because the message ledger has their metadata, not their bytes.
A 👎 reaction is a reliable human signal and points at this command, but does not execute it. The
host deliberately does not infer “context pollution” from tone or let a model silently erase state.

An answer-review gate watches a deterministic five-percent sample by default, in `shadow` mode. Its
cheap classifier receives only the current durable request and final visible reply, never the old
conversation or memory that might have caused the drift. It returns one typed category: direct
answer, non-answer, process-over-result, context bleed, or unknown. Shadow review is asynchronous,
changes no reply and writes hashes plus the verdict to `answer-review.jsonl`; a missing or malformed
verdict fails open. `AGENTBOX_ANSWER_REVIEW=suggest` is an operator rollout decision: only then, and
only for a sampled failure at confidence 0.85 or higher, the host appends a clearly attributed
`/retry` suggestion. No verdict executes a recovery action.

The board is advisory like claims, with one enforced exception: **when a task names a
reviewer, its assignee cannot move it to done** — the attempt lands in `review` with a
note saying so. A gate the worker can wave itself through is decoration; everything
else is visible rather than impossible, the same trust model as the rest of the
system. Agents hold one tool (create/take/update/list) and see their own live tasks in
every prompt beside the plan, because a board nobody re-reads is a board nobody works
from.

## 26. The credential vault

A secret is a named value with grants: holder (`agent:<id>`, `principal:<id>`, or
`*`), optional expiry. Resolution hands back a value only when a live grant covers the
caller, and every resolution — allowed or refused — is audited, because a credential
whose use leaves no trace is the thing an audit exists to prevent. An expired or
unreadable expiry is dead, which is the safe direction. No read path returns a value;
a list shows names, descriptions and grants.

For holder and destination checks follow [the grant contract](22-domain-model.md).
Host-only grants exclude the sandbox. An explicit sandbox grant allows a named value to
reach a command through its environment or supported stdin path (see
`src/host/sandbox-secrets.ts`). Assume programs inside that trust domain can read it.
The host keeps values out of prompts and audit records.

## 27. The door out of the box

`RunOnHost` is the one way an agent reaches the machine the orchestrator runs on: a
USB device, a desktop automation script, a CLI installed on the host. It is off by
default, and off means the tool is **absent** — not offered and refused — so an agent
on a box without it never learns it might have asked. On, every host command still
pauses for a person to approve the exact text, by construction rather than by a
configurable list an operator might leave empty. Commands run under a directory the
operator chose (no default: a default would be this code choosing what an agent may
reach), through the login shell, as a single shell argument so a filename with a
space is data. An approved command runs with the orchestrator's privileges where the OS
sandbox allows (INV-1344, docs/06 §9): writes only under that directory, the temp
directory and what the operator listed; network only through the egress relay; `~/.ssh`
and its kin never writable. The approval is a person reading `npm test`; the sandbox is
what bounds everything under it that the person did not read. `hostExec.sandbox: "off"`
is the written opt-out; where the sandbox cannot be applied the command is refused, not
run bare.

## 28. Chat channels

A channel is a front door, not a second product: one message in, the addressed agent
runs an ordinary turn through the ordinary gates, and what it said goes back as the
reply. Closed by default — a bot handle is discoverable, and an unauthorised sender is
told exactly one thing: their own `channel:id`, which is the string an admin needs to
add them as a person. Permission belongs to the person (their role); context belongs
to the room (each chat is its own conversation). An approval that pauses a
channel-driven turn is pushed back to whoever asked, because the person on the phone
is exactly the person not looking at the page.

## 29. The turn engine, hardened

Four properties added after a comparative review of durable-harness practice, and a fifth
from the INV-1340 eval:

- **Long turns** (INV-1354, `src/host/turn-budget.ts`). By default `turnBudget.calls` is zero
  and `turnCallWarning` is 60. The host alerts administrators once on call 61 and continues.
  Positive call limits keep the existing 80% model warning and hand-back policy. At a round
  checkpoint, ongoing work must still show progress and pass the wake policy. Goals retain
  their own continuation rules. The identical tool call
  past `turnBudget.repeats` (default 3) is not run again; the previous result comes back marked as a replay. The
  consecutive-round loop detector (progress.ts) stays; this catches the varied busywork it
  cannot, and stops a repeated call before its fourth run rather than after.
- **An image the provider refuses is not the turn's death** (INV-1353). MiniMax answered a
  WebP screenshot with "invalid image content … unknown format" and the turn died on it, four
  times in four. Now that 400 is classified beside the size rejections: every image block in
  the conversation is replaced by `[an image was attached here, but the model refused it: …]`,
  the round is retried once under the same bounded counter, and the recovery is an event
  (`image_refused`). `read_file` attaches an image only when the bytes carry a PNG/JPEG/GIF/WebP
  signature, so a text file called `a.png` is refused as not-an-image rather than sent. Open:
  screenshots are WebP, which MiniMax cannot decode at all, so on that provider the `computer`
  tool is blind until the box can hand back PNG; the turn survives, the screenshot does not.

- **Truncation honesty.** A `max_tokens` stop with output far below the cap this code
  sent is a response the context squeezed, not an answer. It is discarded — a tool
  call cut mid-JSON is not evidence — and the round sheds and retries under the same
  bounded counter as a rejected request. Its cost is recorded *before* that
  classification runs, an ordering that is now load-bearing: spend must not vanish
  with a response we chose to throw away.
- **The race catalog.** Every check-then-act across an await boundary has its two
  legal histories stated in a test that forces both orders with a gated turn runner.
  The catalog is the contract: the next concurrency change breaks a named test, not a
  user.
- **Mid-turn steering.** The user's queued messages for a conversation are consumed at
  the running turn's next round boundary, mid-task, with the work intact. Only the
  user's own messages steer; a teammate's message keeps its own turn and causal
  record, and scheduled or resume kickoffs are exempt so their reports are never
  buried inside an unrelated reply.
- **Safe replay on resume.** The transcript's tool_use block is already the durable
  record of a call — nothing mutates arguments between the model and the tool — so a
  resumed turn re-executes interrupted *pure reads* from the block alone, marked as
  re-run so a second resume does nothing twice. Everything with a side effect keeps
  the honest "outcome unknown" treatment.

## 30. Scopes: authority as one named object

An agent's power was scattered — a tool allowlist on its profile, secret grants in the
vault, an egress list on the relay, a work directory in the box — and lining them up by
hand for "this agent, on the vendor project" was several edits that could disagree. A
**Scope** binds them into one named object that agents are placed into: name it once,
add a secret or narrow the tools, and everyone in the scope moves together; remove an
agent from the scope and it loses all of the scope's authority at once. This is the
vault's Grant grown up — a grant answered "may this holder use this one secret", a
scope answers "what may an agent in this project reach at all", and a secret grant is
now one line of it.

Two facets are enforced today. **Tools**: a scoped agent's offered tools are the
scope's list, replacing the profile's own, because an agent in a scope is defined by
it. **Secrets**: `RunOnHost` resolves a secret the caller's scope lists, audited as a
scope grant exactly as a direct vault grant is — the vault still owns the value, the
scope owns the authorization. Two facets are declared but not yet enforced —
`egressHosts` and `filesRoot` — because the relay's allow list and the box's work
directory are global infrastructure whose per-scope enforcement is a box-protocol
change of its own; the fields are here so that change has a place to read from and no
migration when it lands. `scopes.json` is 0600, because a scope names secrets and is
the shape of who-may-do-what.

## 31. Provider per agent

Agent identity and runtime are separate: an agent may name its own provider preset and
model, and the reviewer can run a bigger model than the tidy-up agent without either
knowing. Absent, an agent runs on the installation's default. The selection is a pure
function (`effectiveProviderFor`) so it is testable without a credential; the
orchestrator caches one client per distinct provider shape, because building one per
turn would be waste. A per-agent provider whose credential is missing is *not*
silently fallen back to the default — that is the exact silent-model-swap the config
work fixed — so the turn fails with the clear message `createClient` already throws.

## 32. Per-person spend caps

The box budget (`AGENTBOX_BUDGET_TOKENS`) caps everyone together; a run can be under it
and still be one person spending everything. A per-person cap
(`AGENTBOX_PRINCIPAL_BUDGET_TOKENS`) turns the spend attribution of §24 into control:
"no one channel user gets more than X in the window". The model-call gate carries the
driving principal, and refuses on their behalf when their own windowed spend is at or
over the cap — while the same box, and every other person on it, is unaffected. Work
nobody drove (a wake, a scheduled run) has no principal and is subject only to the box
budget. Configured the same way the box budget is: an environment variable, or the
config file's env map.

## 33. The tool roster: resident and deferred

Forty-nine built-in tool definitions rode in every request, about 73 KB, and the step
ledger for 2026-09-24..10-24 (1,835 calls) showed eighteen of them doing all the work:
`bash` alone was 51%, and thirty definitions were called once or never. Anthropic's
"Building agents" (2026-10-22, INV-1339) puts the point where tool choice degrades at
thirty to fifty definitions. So the roster is split, not renamed (INV-1341,
`src/host/tool-roster.ts`):

- **Resident** — in every turn's list: the daily tools (`bash`, the four file tools,
  `computer`, `Tasks`, `ShowUI`, `SendToAgent`, `SetTodos`, `Checkpoint`, `WebFetch`,
  `WebSearch`, `RememberFact`, `ReadHistory`), what faces the person (`AskUser`,
  `NothingToSay`), `Delegate`, `Goal` (the prompt tells the agent to call it), the browser's core four (`browser_open`, `browser_snapshot`,
  `browser_read`, `browser_act`), the connector doors (`connector_request`, `FeishuWrite`,
  `DingTalkWrite`) and `RunOnHost`.
- **Deferred** — everything else `buildTools` offers: still built, still narrowed by the
  same profile, scope and routine rules, still dispatched by its own name with its own
  side-effect tier and gate — but found through `FindMcpTool` and called through
  `UseMcpTool`, the pair that already did this for external tools. The catalog is one
  catalog: a `## built-in (n)` section above the services. `FindMcpTool`'s description
  names the deferred tools, so the model knows they exist without a round trip.

| with every flag on | definitions sent | bytes |
|---|---|---|
| before | 49 | 73,145 |
| after | 26 resident + the pair = 28 | 49,412 |

The split applies only when the offered list is over the thirty-tool budget: an agent whose
profile, scope or routine already narrowed it to a handful keeps that handful whole, with no
pair. Nothing is renamed, so no stored allowlist, skill `allowed-tools:` line, scope, activity
phrase, idempotency key or tier table changes meaning; a deferred name in a routine's tool
scope keeps the pair offered. A fork gets the resident list and no pair, as it got no MCP
tools before. What was *not* done, and why: the nine `browser_*` tools were not merged into
one `browser` tool, because their tiers differ (observe / self / reach) and a merged tool
would need a per-action tier decision that the gate, the activity phrases and the records
do not have today; deferring the five unused ones gets the same list length without that
risk. `SetPlan` / `ClaimWork` were likewise deferred rather than folded into `Tasks`.


**A refusal names the limit, where it is applied (INV-3472).** A call to a tool that was not
offered is refused in the turn, before dispatch, and the turn holds the reason when it refuses:
the run was started with a set of tools and this is not one (the turn holds the set, not the rule
that shaped it, so the sentence names both a routine has: its `allowed-tools`, and what read-only
handling leaves out); an unattended run that declares none is not given it; a fork was started
without it; or it is not on this turn's list. The answer is one of those four sentences, each
ending with what the host knows: the refusal applies to this call and revokes no other tool
(whether the other tools work is not the host's to promise). Causes that already had a sentence
(the sandbox is not running, host execution is off, an external tool) keep it. A fork's refusals
are written to the fork record with their limit, and the turn that reads the fork's result (done,
failed, or not continued after a restart) gets a `[host record: …]` line beside the child's own
words: which tools, which limit, and that each refusal applied to that call alone. The tool name
in that record is the model's text, so it is kept only when it is shaped like a tool name and is
otherwise recorded as unrecognised. That line is diagnosis. It lends the parent nothing and
offers the child nothing.

**A closed route tells its engine why (INV-3474).** A delegated engine reaches our tools through
a per-job route, and the route can close while the engine still runs. The place that closes it
records why; that reason is kept with a digest of the route's bearer (never the bearer, in memory
only), and a caller that presents that bearer is answered with the reason as a sentence, still as
a 401. Every other caller gets the one answer. It opens nothing. The decision, and how it narrows
the one-answer rule, is [133](133-closed-route-says-why.md).
