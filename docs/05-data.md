<!-- doc: 05-data
     title: Data
     family: spec
     status: current
     domain: storage
     updated: 2026-12-25
-->
# Data

There is no database server. The data model is the filesystem (four SQLite files where a transaction or
an index was needed: `personal-boxes/personal-boxes.sqlite`, `personal-boxes/auto-personal-box.sqlite`,
`agents/transcript-index.sqlite`, the control plane's `control/control.db`), and that is a decision with real
consequences — the ones it buys are in §6, the ones it costs are in §7.

## 1. Where state lives

Three places, and which one a thing is in determines what destroys it.

| Location | Survives | Destroyed by |
| --- | --- | --- |
| **Host state dir** (`~/.agentbox`; an organisation's `/state`; or a self-contained box's `hostd` volume) | container recreate, image upgrade | deleting it |
| **Box volumes** (`work`, `config`) | container recreate, image upgrade | `docker volume rm`; on Kubernetes, deleting the sandbox's data |
| **Container layer** (everything else) | `docker stop`/`start` | `--recreate`, image upgrade |

The third row is why the first two exist. Recreating a container is what upgrading an image
means, and it takes the whole writable layer with it.

How many volumes a box has follows from where its orchestrator runs. A box driven from outside —
the desktop app's, and every member's sandbox in an organisation, whose orchestrator is the server
— has two, `work` and `config`. A box that runs its own orchestrator — `--with-host` under Docker,
a multi-tenant control plane's tenant — has a third, `hostd`, for that orchestrator's state
(`docker/box/entrypoint.sh` writes `/home/hostd/.agentbox` only with `AGENTBOX_HOST_ENABLED=1`).
On Kubernetes the caller chooses: `TENANT_VOLUMES` in `src/control/kubernetes.ts`, `BOX_VOLUMES`
in `src/box/kubernetes-box.ts` (INV-2349).

## 2. Orchestrator state

`~/.agentbox/` on the host, or `/home/hostd/.agentbox` on a volume, mode 700 in the
self-contained topology.

```
FORMAT                      the home's format number, one integer (§2.0)
format-migrations.jsonl     each format the home was brought to: which, when, by which app version (§2.0)
token                       box API bearer, 0600
ui-token                    web UI shared secret, 0600
config.json                 settings decided once
activity.jsonl              recent activity for the feed
auto-review.jsonl           one verdict per reviewed tool call (auto-review.ts; shadow or enforce)
skill-provenance.jsonl      which agent the host saw write each skill (skill-provenance.ts)
hooks.json                  lifecycle hooks in Claude Code's dialect (hooks.ts); read on mtime
trace-spool/                OTLP trace batches the collector did not accept, resent later (trace.ts, INV-3584); 0700, files 0600
org-knowledge.jsonl         the organisation's knowledge, L1: one extended memory record per line (org-knowledge.ts, INV-1726)
memory-conflicts.jsonl      pairs of items of different layers that disagree, by version (memory-conflicts.ts, INV-1732)
activations.jsonl           an organisation's admissions: who an Admin activated, who asked to join, who left (activations.ts, INV-2202, INV-2220)
principals.json             the roster: each person, their role, the identities they hold, and their home agent (§2.2g)
agents/<agentId>/
  profile.json              identity and persona
  config-versions.jsonl     every version of its configuration, and where conversations and tasks switched (INV-1669)
  conversation.jsonl        legacy/current transcript until the first explicit context switch
  conversation.jsonl.epochs/
    state.json              context epoch, mode, schema and idempotent switch operations
    0/                      archived legacy transcript/plan/todos/heard/reactions/checkpoints
    <epoch>/                active or historical files for each later context epoch
  conversations/<id>.jsonl[.epochs/]  the same layout for an outside-chat conversation
  memory.md                 legacy: imported once into memory.jsonl, then left alone
  memory.jsonl              what the agent remembers, one record per line
  plan.md                   the agent's plan; rendered into every system prompt
  todos.json                the agent's todo list, same
  box-owner                 this agent's claim on its desktop, 0600
```

### 2.0 `FORMAT` — the home's format number (INV-2201, docs/106 §6)

`FORMAT` holds one integer: the format of everything else in this directory. `src/home-format.ts`
owns it. A home with content and no `FORMAT` is **format 0** — every installation written by
0.4.9 or earlier. A home that does not exist yet is created and stamped with the current number.

Changes to stored data are **numbered migrations**, `HOME_MIGRATIONS` in that file: migration `n`
brings a home from `n - 1` to `n`. At start, in `src/cli.ts`'s `main` — the one place every command
passes — a command that uses the installation's home has each migration the home has not had run
in order, before it reads or writes anything. The read-only report `eval outcomes` checks format
compatibility without creating or upgrading the home. Formats 0–3 share the ledgers it reads.
A migration changing those ledgers must cover this reader too.

Which commands those are is a list (`HOME_COMMANDS`), and every command the dispatch knows is on
it or on `HOMELESS_COMMANDS`; a test holds the dispatch to the two. A word that is no command
makes no home. Homeless: `help`, `where`, `providers`, `probe`; `mcp` and `skill`, which a client
machine runs against somebody else's installation; `node` (an organisation's node has a state
directory of its own and never a personal installation, INV-1697), `box connect` (a machine being
given to another installation), `box build` / `box push`, `watchdog` and `supervise` (clients of
the side door), and `supervision` (started by the app once the server answers, which has opened
the home by then). None of these made `~/.agentbox` before the number existed, and none does now.

1. If the migration rewrites stored data (`rewrites: true`), has work in this home (its optional
   `needed(home)` — absent means it always has), and no copy has been taken in this start, what it
   changes is copied first (`src/host/format-backups.ts`, INV-2772), named `<time>-before-format-<n>`
   beside the other backups. A rewriting migration names the paths it changes (`backs`); the copy
   holds every path named by a rewriting migration still to run in this start, and if one of them
   names nothing, the whole home (the host's own snapshot, `backup.ts`). Format 2 names
   `principals.json` and `activations.jsonl`, format 3 `deliverables`. The copy is bytes: an entry
   the kept-files store shares by hard link becomes a file of its own, and `deliverables/.blobs` is
   left out because every entry already carries its bytes. A migration that only stamps takes no copy.
2. The migration runs. A rewriting migration whose `needed` says this home holds nothing for it
   is a stamp here: it is not run and no copy is taken. `needed` only reads, and reads a missing
   or torn file as nothing to do.
3. A line is appended to `format-migrations.jsonl`: `{ format, from, name, at, appVersion, backup? }`.
4. `FORMAT` is replaced atomically with `n`.

A migration that throws leaves `FORMAT` where it was; the start is refused with a message naming
the migration, the format the home is still at and where the copy is, and the next start runs it
again. A crash between steps 2 and 4 does the same. So a migration is **idempotent and safe to
meet its own half-finished work**, and is never edited or renumbered once a release has shipped
it: a home that had migration 3 has had it, and the fix for a wrong one is migration 4. One
process brings a home forward at a time (`FORMAT.lock` names its holder; a lock a crash left is
taken over, a live holder stops the second start with a message).

**Undoing a migration from its copy.** Each copy holds `format-backup.json`:
`{ home, format, paths, absent }` — the home it is of, the format the home was at, the paths copied
(`null`: the whole home) and the named paths the home did not have. With LumenBox stopped: replace
each of `paths` under the home with the copy's (or, for `null`, the whole home except `FORMAT` and
`format-migrations.jsonl`), remove each of `absent`, and write `format` into `FORMAT`. The next start
runs the migration again, with a fresh copy; the ledger keeps both runs.

**How many copies are kept.** Once a start has taken a copy, the copies of this home past the newest
`AGENTBOX_FORMAT_BACKUP_KEEP` (default 3, at least 1) are removed, and the one the ledger names for
the most recent migration is kept whatever its name sorts as. Each removal is logged with its path
and size before it happens. A copy is this home's when its name is `<time>-before-format-<n>` and
its `format-backup.json` names this home or is missing (a copy taken before there was a marker was
of this home). Nothing else in the backups directory is touched: `agentbox backup`'s dated snapshots
(`<time>` alone) keep their own count (`AGENTBOX_BACKUP_KEEP`, `backup.ts`), and what a release,
a person or another home put there is never removed. A prune that fails is logged and the start
goes on. `agentbox doctor` reports the directory's total, split by who wrote it, and which copies
the next upgrade would remove; it removes nothing.

**A home that cannot be written.** When stamping fails because the home is read-only or another
user's (`EACCES`, `EPERM`, `EROFS`), the format is at or below the current one, and no migration
that rewrites and has work in this home is owed, the command says so once on stderr and goes on: `usage`, `agents`,
`audit export` and the like read such a home as they did before there was a number. If a
rewriting migration is owed, the layout is not one this version reads, and the command stops with
a message saying which. A newer home is refused whether or not it can be written.

**What a refusal looks like.** A refused home ends the command with exit status 78
(`HOME_REFUSED_EXIT`) and one `error:` line. The desktop app treats that status apart from a crash
(`electron/home-refused.cjs`): it does not restart the server, it shows that line in a dialog
titled "LumenBox cannot open its data", and quits. "Another process is upgrading" is the one
refusal that is an ordinary failure (exit 1), because starting again a moment later is the answer —
the app's restart does exactly that.

**The downgrade fence, for the whole home.** A binary that finds a number higher than it knows
stops before reading anything else, saying which format it found, which version wrote it (from
the ledger) and that a newer LumenBox is needed. It changes nothing. This is the fence §2.2.0
builds for one transcript, for all of it. A `FORMAT` that is not a whole number is refused the
same way rather than read as 0.

**Format 1 is the layout this document describes, as 0.4.9 wrote it**, stamped without rewriting
anything. It includes both forms of each repair that still finds its own trigger, because each is
lazy or depends on what only a running host knows: the MiniMax key rename in `config.json`
(`config-migrations.ts`, when that preset is in use), `boxes.json` made from `box.json` on first
read, channel grants re-keyed to principals (when the channels are connected), `memory.md` imported
once into `memory.jsonl`, and a transcript moved under `.epochs/` by its first `/new`. They stay
where they are; a future change that needs one of them finished everywhere is a numbered migration.

**Format 2 makes roster people of activations nobody signed in on** (INV-2220, docs/109 §3). Until
it, an activation was a record that became a person at their first web sign-in; from it, the
Admin's act makes the person. The migration (`enrolStandingActivations`, `src/host/enrolment.ts`)
reads `activations.jsonl` and, for every activation that stands, made nobody and has not left,
adds the person to `principals.json` exactly as an activation now does — id and identity
`<door>:<subject>`, the name and role the activation carries, the link stamped with the door's
incarnation — and appends one `enrolled` line with `migrated: true` (§2.2f). It rewrites the
roster, so it and the ledger are copied first — but only where there is such an activation
(`standingActivationsOwed`). Every personal installation, and an organisation whose activated
people have all signed in, is stamped: no copy, and a home that cannot be written is read as
before. It is limited to a door `channels.json` still has at the
activation's incarnation, and to the app that door's newest ledger line names; it reads only the
home, so an app replaced since that line under the same door id is the one case it cannot tell.
Somebody already on the roster through that identity is not duplicated and keeps their role. A
roster that cannot be parsed fails the migration and the home stays format 1. It makes no box, and
neither does the server afterwards on these people's behalf: somebody made by the migration keeps
what they were activated under, a box at their first use, whatever `personalBoxAt` (§2.5) says. A
home that has such activations and cannot be written is refused until it is upgraded writable.

**Format 3 shares one copy per digest in the deliverables' store** (INV-2769, §2.7a). Before it,
each key's entry was a file of its own, so the same bytes delivered on a task and sent in two
conversations were on disk three times. The migration (`shareKept`, `src/host/kept-files.ts`) makes
every entry a hard link to `deliverables/.blobs/<sha256>`: the first entry of a digest by linking it
there (no bytes copied), each later one by reading it, checking it against the digest it is named by,
and renaming a fresh link over it, so an entry is at every moment the old copy or the link. An entry
whose bytes no longer match its name is left alone — readers already refuse it. `deliverables` is copied
first only where an entry is not yet shared (`keptNeedSharing`); a home with no kept files is stamped.
A home whose board is elsewhere (`AGENTBOX_TASKS_LOG`) is not reached; its new entries share from
then on and its old ones stay a copy each.

**The upgrade fixture.** `src/fixtures/home-0.4.9/` is a home 0.4.9 wrote — two agents, a
conversation with a tool call, a memory record, a plan, a task, `config.json` — produced by
`scripts/upgrade-fixture.ts` from a checkout of the `v0.4.9` tag with the real writers, and kept
as files. `src/home-format.test.ts` copies it, opens it with the current code, and reads all of
it back. A change to how any of those files is read or written keeps that test green or comes
with a migration; each stable line adds the fixture its last release wrote (docs/27).

### Result-check authority

`result-checks.jsonl` is a durable record of operator-granted check policies, activities and
cumulative reservations. `verifications.jsonl` remains the single verdict record; neither
ledger creates a new user task. Default policy is manual: submitting a result does not itself
authorize model expenditure. An operator can authorize exact file/hash checks, or a model check
with a concrete purpose, acceptance, exact read paths, K reviewers and total round, dispatch,
call, time and configured-currency limits. File checks have a three-round and 60-second total
limit and read complete bounded raw file bytes, including binary artifacts. Passing file conditions is not acceptance of the user's whole request.

A goal/version change invalidates the policy. Evidence versions identify activities; a version
covers the evidence lines and the files handed over (deliverables), so a revised file is new
evidence and its resubmission is not refused as one already made (INV-2035). Unchanged
evidence is never dispatched twice, including no-verdict replies or disagreement. New evidence
can consume a remaining round; it cannot reset the work-root account. Each physical provider
attempt reserves worst-case cost from declared context/output bounds and configured rates
before calling; failures, process restart and regranting do not refund it. Unpriced or unbounded
models are held. These are conservative allowances, not a claim of exact invoiced spend.

The review execution reads only the approved task, original conversation and exact evidence
paths. No delegation, MCP/native escape, write, shared-memory, lifecycle-hook, memory-selection
or summarizer calls are available to it. A stopped/expired/stale activity cannot spend again.
Check identity is carried in the turn ledger; interrupted checks stop on restart, including older executions in the reserved check namespace. They cannot recover as ordinary agent work.
The operator's check API is `GET/POST /api/tasks/checks`; POST requires admin, readable task and
current goal/evidence versions. GET is read-only for authorized task readers. Check policy and
stop controls are not exposed as agent tools. Business acceptance remains a separate action.

### 2.1 `profile.json`

```jsonc
{
  "name": "Ada",                    // unique-ish label, ≤72 chars, whitespace collapsed
  "description": "…",               // becomes the persona in the system prompt, ≤2000 chars
  "title": "coordinator",           // optional subtitle
  "avatarColor": "#7aa2f7",         // optional
  "hidden": false,                  // removes it from listings, stays functional
  "displayIndex": 1,                // its desktop; stable for the agent's life
  "createdAt": "2026-08-19T…Z",
  "updatedAt": "2026-08-19T…Z"
}
```

Written atomically — temp file plus rename — because it is read on every prompt assembly and a
reader that catches a half-written file sees invalid JSON. A corrupt profile removes that agent
from listings rather than failing the roster.

`displayIndex` is allocated as the lowest free index, so a deleted agent's desktop is reused,
capped at 32. An agent created before the field existed is backfilled on first use rather than
defaulted to 1, which would silently share a desktop.

### 2.1a `config-versions.jsonl` — the configuration's versions (INV-1669)

Beside `profile.json` (`src/agents/config-versions.ts`). A `version` line per version, numbered from
1: when, who (a person's name, or `before version history` / `as first seen` / `changed outside
Configure` / `standing files changed in the box`), `restoredFrom` when it is "go back to version n",
and the configuration — persona, `tools`, `toolPermissions`, provider, model, fallbacks, scope, and a
16-hex hash per standing file as the last turn read it. The files themselves are the box's and are
not kept here: the hash says that one changed and when. Name and teams are not configuration.

A Configure save writes a version when the settings differ from the last; going back writes a new
one and rewrites none. A turn records the version it began under (`configVersion` on the turn
ledger's `begin` in `turns.jsonl`) and is held to it until it ends — the offered tools, the model
and the ask-before setting the policy gate reads — so a save applies from the next turn. A `use`
line is written only when a conversation or a task starts running under a version it was not
already on: these are the switch points the task detail and the conversation header show. Never
compacted; it grows by a line per save and per switch.

### 2.2 `conversation.jsonl`

Append-only, one JSON object per line, four shapes:

```jsonc
{ "role": "user",      "text": "…",        "at": "…" }   // what the person or the wake prompt said
{ "role": "assistant", "text": "…",        "at": "…" }   // prose only
{ "role": "assistant", "kind": "blocks",  "blocks": [ … ], "at": "…" }  // text + tool_use
{ "role": "user",      "kind": "results", "blocks": [ … ], "at": "…" }  // the matching tool_result
{ "role": "user",      "kind": "summary", "covers": 127, "text": "…", "at": "…" }  // stands in for the first 127
```

Two fields ride on entries and are for whoever reconstructs what happened, never for the
model: `causedBy` (the ids of the messages that opened or steered the turn — the same ids
`messages.jsonl` and the inbox carry) and `turnId` (the id `turns.jsonl` records for the turn
that wrote the line, on every entry a turn writes; absent on the compaction summary and on
entries from before INV-613).


Invariants:

- A `results` entry immediately follows its `blocks` entry. Replay trims orphans at the edges,
  because a result with no call is a protocol error to the model.
- `blocks` are the model's own content blocks, not a rendering of them. That is the point:
  see [04-design.md](04-design.md) §6.
- Images are stripped from stored results and replaced with a note. A transcript would
  otherwise be mostly base64.
- An unparseable line is skipped, not fatal.
- A `summary` entry stands in for the first `covers` entries of the window it was written in.
  Assembly starts from the newest summary and sends the tail verbatim; everything it covers stays
  on the disk and stays readable by a person. **Compaction changes what is sent, never what is
  stored** — see §2.2.1.

Observed sizes: a few KB per light conversation, ~180KB after a day of heavy computer use. The file
still grows without bound; what is bounded is the request built from it (§2.2.1).

#### 2.2.0 Context epochs and `/new`

A conversation has an independent, monotonically increasing **context epoch**. This identifier is
not a channel incarnation, task attempt, request id or new conversation address: it says which
transcript/plan/todo view the model is currently allowed to continue. Legacy conversations are
epoch 0 without metadata. The first successful `/new` creates `<transcript>.epochs/state.json`,
moves the legacy files without rewriting their bytes into `0/`, and makes epoch 1 current. Later
epochs live under the same directory. The outside `conversation` id and channel delivery address
do not change.

`state.json` is schema 1 and contains the current epoch plus the list of committed switch
operation ids. A switch is written `prepared` and then committed atomically; startup finishes a
prepared switch. Re-delivery of the same channel message returns the epoch it created, even after
newer epochs exist, and never clears the newer one. A different operation must compare the current
revision. Corrupt or unknown state fails closed instead of falling back to epoch 0.

The first migration leaves a directory at the legacy transcript pathname as a **downgrade fence**.
An older binary therefore fails visibly instead of appending new messages to the archived polluted
topic. Rollback requires a version that understands epochs or an explicit offline migration. No
old transcript, summary, plan, todos, heard context, checkpoint or reaction is deleted. Ordinary
prompt assembly reads only the captured current epoch; explicit history and audit export may read
all epochs. The web conversation picker continues to list the external conversation once, not once
per epoch.

`/new` is a host control action, never text sent to the model. Version one supports only an
independent private outside-chat conversation. It refuses the team `main`, groups/rooms, forks,
unknown conversation names and commands without a durable channel message id. It also refuses while
the scope has a running/open turn, queued request, an `open`/`doing`/`blocked` task, delegation, pending question/approval,
unconfirmed delivery, channel work or pending attachment. Refusal changes no queue or task. The
permission check uses the existing person/box rules. A task in `review` does not hold execution
custody: its work is already finished and the durable board keeps it waiting for the person's
verdict, so it remains visible but does not trap the conversation in its old context.

The turn ledger stamps `contextEpoch`. A restarted turn from an older epoch is ended as
`context-superseded`, not replayed. In-process turns resolve transcript and durable-state paths from
the epoch captured at their start, so a late old result stays in the old record. Personal/shared
memory writes reject a stale epoch. Automatic extraction and episode batching carry guards for all
source exchanges, so an old buffered exchange cannot hitchhike into a later epoch's batch.
Normal `/new` still permits strictly relevant long-term memory and normal tools; it is not clean
mode, does not delete memory, and does not revoke standing permissions.

`/new --clean` advances to an epoch whose persisted mode is `clean`. The state transition has the
same private-chat, permission, idle-custody, crash-recovery, revision and idempotency gates as
ordinary `/new`; an old schema-1 state without `mode` reads as `normal`. Clean is a context
isolation boundary, not a factory reset, permission change, provider switch, incognito session or
deletion operation. It retains host safety/authority policy, configured agent identity and the
messages recorded inside the new epoch. It excludes personal and shared memory (including omitted
indexes), skills, tasks, plan/todos, heard-room context and sibling-conversation hints.

The first clean slice is deliberately text-only. Prompt assembly offers zero tools; tool dispatch
independently rejects even a fabricated call, including `Recall`, `ReadHistory`, memory writes,
shell, files, desktop, connectors and MCP. Channel attachments are rejected before storage while
the conversation is clean. Automatic exchange extraction, summary extraction, episode creation and
pitfall learning are guarded at their write source, so clean content cannot later enter personal or
shared memory. Existing memory remains on disk and remains usable by other normal conversations.
An ordinary `/new` from clean advances again in `normal` mode and says that memory and tools have
been re-enabled under their normal relevance and permission gates.

Offering no tools is not enough on its own: the prompt has to stop asking for them (INV-761). The
first real clean request (2026-09-26) met a prompt still telling it to search, and MiniMax-M3 wrote
its calls as text until the output cap; the loop was delivered and the task closed as done. So a
toolless turn renders a recap without the tool lines, the conduct guards — each of which answers
with a demand for a tool call — do not fire where no tool was offered, and every final answer, in
any context, passes the output gate (`src/host/output-integrity.ts`): a reply that is call markup
written as text, or a repetition loop at `max_tokens`, is discarded before it reaches the
transcript the channels deliver from, asked for once more, and a second one fails the turn instead
of completing the task. Replies stored before the gate existed go back to the model cut at the
markup; the record on disk is not edited.

`/recover <taskId>` advances to a persisted `recover` epoch after the same private-chat,
permission, idle-custody and operation-id gates. The task board remains the sole task truth: it
stores the immutable source-message pointer plus bounded recovery-attempt records, while the
message ledger stores the original request. Prompt assembly excludes the same learned and
historical inputs as clean mode and accepts only the host-built recovery packet containing that
request, mechanical task state and unverified evidence pointers. The first slice is text-only and
tool-free, performs no automatic learning, and never replays side effects. A normal `/new` exits
either isolated mode. Refusal or duplicate delivery creates neither a second task nor a second
attempt.

`/retry` is the task-independent sibling. It is allowed only from a normal independent private
conversation and selects the most recent assistant turn that has a durable `turnId`, a person-opened
user entry, and `causedBy` message ids. Every id must resolve to a whole message from the same
identity and conversation; missing, cross-conversation, empty or attachment-bearing sources are
refused before the epoch changes. A successful retry advances to `recover`, carries the original
messages in order, opens no task, offers no tools and learns nothing. Redelivery is keyed by the
channel message id and cannot start a second retry. A negative reaction only suggests `/retry`; it
is evidence that a person disliked an answer, not authority for automatic deletion or re-execution.

`answer-review.jsonl` is a sampled quality ledger, not another transcript. Each row stores time,
agent, conversation, source message id, mode, typed category, confidence, reason, latency and
SHA-256 hashes of the request and reply; it stores neither body. Sampling is a stable hash of the
message id, so restart and redelivery do not move a case in or out of the cohort. Default mode is
`shadow` at five percent (`AGENTBOX_ANSWER_REVIEW_PERCENT`); `off` makes no call and `suggest`
allows a high-confidence failure to add a host-labelled recovery hint. Classifier failure becomes
`UNKNOWN` and never changes delivery. The ledger follows its box into audit export.

#### 2.2.1 Compaction

Past `AGENTBOX_COMPACT_AT_TOKENS` (default 60,000, estimated at four characters per token) the
entries before a cut point are summarised into one `summary` entry, which is appended to the
transcript and used from then on. `AGENTBOX_COMPACT_KEEP_TOKENS` (default 20,000) is the tail kept
verbatim, so recent work is never a paraphrase. Both are read when used, so a value in config.json applies like an exported one, and a
trigger is held under 90% of a known window. A Custom endpoint's own "compact at" (`compactAtTokens` on its saved slot) replaces both the
variable and the window's 65% for that endpoint (at least 20,000 tokens), held under 90% of a known window.

Invariants, both load-bearing:

- **The cut lands on a pair boundary.** A `blocks` entry and its `results` are one exchange to the
  API; a cut between them produces a request the API rejects. The chooser walks back until the
  entry before the cut ends an exchange, and gives up rather than cutting if it cannot.
- **A failed summarisation does not fail the turn.** It writes a `summary` entry saying the entries
  were dropped and why, and telling the model to treat what it cannot see as unknown rather than as
  not done. Loud, because silent trimming is the failure mode that produces an agent confidently
  redoing or contradicting its own work.

Measured on a real 166-entry transcript: 26,473 tokens became 1,672.

#### 2.2.2 Within one turn

Compaction above runs once, before a turn. It cannot help a turn that outgrows the window on its own,
and a computer-use turn does exactly that: one screenshot per round, up to `AGENTBOX_MAX_ROUNDS`
(400) of them, all still being sent on the last one.

Measured on eight real rounds against this box: the request was 71KB and an estimated 13,553 tokens,
of which **94% was images**. So the guard is about images and nothing else:

- **Before each request**, if the estimate exceeds the trigger, every screenshot except the newest is
  replaced by `[screenshot removed to fit the context window]`. An agent deciding where to click
  needs the screen as it is now; the screen thirty actions ago is a claim about the past that the
  text already records. On those eight rounds this was an 82% reduction.
- **Only the contents of tool results change**, so the `tool_use`/`tool_result` pairing the API
  requires cannot be broken by it. Verified: all eight results and their ids survived.
- **After a rejection**, the same shedding runs and the round is retried — images first, then all
  images when the provider's complaint is about image *count* rather than size, then the oldest
  oversized tool results. Bounded at `AGENTBOX_MAX_SHED_ATTEMPTS` (3), and when nothing further can
  be shed it fails with what is actually wrong rather than retrying identically.

**Prepared in advance, not on demand.** Compaction used to be synchronous: the first turn to cross
the trigger waited for a summary, measured at 30 seconds on a real 26,000-token history — a pause
landing at random from the user's point of view. There are now two thresholds. At 75% of the trigger
a summary starts *in the background* and the turn goes out uncompacted, because there is still room;
at the trigger it is adopted if ready and computed-and-waited-for if not. A speculative summary
records the window length it was computed from and is discarded if the window shortened underneath
it, since `covers` would then point at the wrong entries. Wasted work is acceptable; wrong work is
not.

The summarising call uses a cheaper model on the same credential where one is known
(`AGENTBOX_SUMMARY_PROVIDER` / `AGENTBOX_SUMMARY_MODEL` override it). It is a plain, tool-free,
text-in-text-out request, and paying the agent's own model for it is the most expensive way to do the
least interesting work. A provider with no cheaper model named falls back to the agent's own rather
than refusing: a deployment with one credential must still be able to compact.

Token estimation is 2.5 characters per token — not 4, which is roughly right for prose and badly
optimistic for JSON, shell output and CJK, and errs in the direction that fails to compact when
compaction was needed. Images are counted as a flat ~1,600 tokens each rather than by their base64
length, which is wrong in both directions at once. The trigger follows the model's real context
window when the provider reports one, so the same code is right for a 200k model and a 1M one.

### 2.2c `shared-memory/<agentId>.jsonl`

The team's memory. Same record shape, one file per writing agent, merged on read.

**Sharded because agents run concurrently**, and two appends to one file are not reliably atomic once
a line exceeds the pipe-buffer size. One writer per file removes the question; merging on read is
cheap. `via` is stamped from the filename rather than trusted from the record, so a shard cannot
attribute its contents to a different agent.

Beside the per-agent directories rather than inside one, so removing an agent does not remove what it
taught the team — that is the whole point of the tier. Under the same root so a custom root keeps an
installation's state together, which means the agent listing has to exclude it *by name*: it
previously survived only because reading an absent profile returns undefined, which worked and was an
accident rather than a rule.

Written by `RememberFact` with `scope: "team"`, and the default is `"self"` because the errors are not
symmetrical: a wrong `team` costs every agent prompt space forever, while a wrong `self` costs one
repeated question. Automatic extraction writes only to the agent's own tier, deliberately — an
unvouched-for note propagating to four agents' prompts multiplies the cost of a bad extraction by
four.

**Who may read a shared record, and whether it is recalled** (INV-1725, docs/98 §4 and §6;
`src/host/memory-scope.ts`). A record may carry the organisation-knowledge fields: `scope`
(`agent` · `box:<id>` · `org`), `surface` (`recall` · `cite-only`), `owner`, `evidence[]` (typed
references — `task:`, `deliverable:`, `receipt:`, `routine:`, `inv:`, `commit:`, `doc:`, or
`<conversation>@<time>`), `validFrom` / `validUntil`, `supersedes` (the version of the record it
replaces), `verifiedBy` / `verifiedAt` / `reviewBy`. One admission check runs in
`readSharedMemory(agent, principal)`, before anything is ranked: `agent` admits the agent that
wrote it; `box:<id>` admits the agents of that box, and only for a person who may enter it
(`mayEnterBox`; the operator's own credential may); `org` admits every reader of the installation.
A scope the code does not know, or a box that no longer exists, admits nobody. Then only `recall`
records (or ones with no `surface`) reach the prompt and `Recall`; a `cite-only` record, or one
whose surface nobody defined, is read only by its version id (`citedById`). A record written before
the fields existed keeps the visibility it had: with a `box` it is `box:<box>`; with no `box` —
older than INV-424 — it is `org`, as it was visible everywhere. `held` and `review` are unchanged.
`audience: "everyone"`, an agent's own promotion to every box, is retired (INV-1727, docs/98 §9
row 4 and §10 question 5): `RememberFact` refuses the field, and an existing record that carries it
is read as if it did not, so it falls back to the box its `box` stamp names — approved or not, no
candidate list, no rewrite. What every box knows is promoted by a person, not marked by an agent.

Rendered as its own section under a tighter budget (1,500 characters against 4,000). Smaller because
every agent writes to this tier, so it grows N times as fast, and a generous budget here would push
out an agent's own working knowledge. Each line carries who learned it and, when the box was told who
was driving, who it is about — without the latter, a fact learned from one person reads as being about
whoever asks next, which in a team is worse than not recording it.

### 2.2d `org-knowledge.jsonl` — the organisation's knowledge (INV-1726, docs/98 §3 and §10)

L1, in a ledger of its own beside the agents rather than in `shared-memory/`: that directory is
sharded so one agent owns each file, and an L1 item's writer is a person's approval. One line per
item, the memory record with the docs/98 §4 fields (§2.2c) and one more, `pinned`:

`{ at, kind: "fact" | "note" | "retraction", text, scope: "org" | "box:<id>", surface?, owner, evidence?, validFrom?, validUntil?, supersedes?, verifiedBy?, verifiedAt?, reviewBy?, held?, review?, pinned?, correction? }`

The correction verbs (INV-1730, docs/98 §7) are lines too. A line with `correction: { verb:
"unverify" | "retract", of: <version>, by, reason, agent? }` is not an item but a verb applied to
the item `of` names: after an *unverify* the item is read as `cite-only` and unverified (out of
recall and the prompt, still cited by id with who doubted it and why, and its owner told); after a
*retract* (a `retraction` line) it no longer stands. A *supersede* is a new item whose `supersedes`
names the old version, owned by the old item's owner and verified by whoever superseded it; the old
item's `validUntil` is that line's `at`, derived rather than written. A held item supersedes nothing.
Unverify is open to anyone who may read the item; retract and supersede to its owner or an Admin.

A `record` ledger (`src/host/org-knowledge.ts`): append-only and never compacted; read whole when
the host starts, a torn last line skipped; each append one line, the torn tail closed first and
synced before it is believed. Nothing is edited in place: a later line `supersedes` an item's
version, a `retraction` withdraws one, an approval follows a hold. An item's id is
`org:<version>` (the same `versionOf` as memory), and that is what an answer cites.

Read only by member turns, through the admission check of §2.2c before anything is ranked; a held
item by nobody. What enters the prompt and `Recall` is a `recall` item a person verified
(`verifiedBy`, `verifiedAt`) whose `reviewBy` has not passed; anything else is read only by its
id (`Recall` with `org:…`), with its state said. Pinned items take their own budget of 1,200
characters on every turn, kept by latest review date and then latest verification, the rest
counted ("N more"); items the turn's words touch follow, ranked by `rankRelated`, in 1,000.
Never read by a guest turn (docs/97), an isolated turn, or a personal installation, which has
none and whose writes are refused (`PersonalInstallationNeverWrites`, docs/98 §8).

Written only by promotion (INV-1729, `src/host/org-promotion.ts`): an agent's `Promote` or an
Admin's promote action (Settings → Memory, the task card) appends the item **held** — `held.question`
says it waits for organisation review — with `owner` (the member who drove the turn; an Admin's own
promotion is that Admin's), `via` (the proposing agent), `source` (`promoted from memory:<agent>/<version>`,
`task:<id>` or `receipt:<id>`) and at least one `evidence` reference. The decision is the next line:
approved is the item again without the hold, with `review: { of, decision, by }`, `verifiedBy`,
`verifiedAt` and, when the reviewer pins it, `pinned`; rejected is the item again, still held, with
`review`. A receipt's id is a digest of its time, subject and decision (`receiptId`). Organisation
review has no setting: it is always on.

### 2.2e `memory-conflicts.jsonl` — items that disagree across layers (INV-1732, docs/98 §7)

One line per pair of items of different layers (L1 organisation, L2 box, L3 an agent's own) that
the memory maintenance pass said disagree, both found live when it said so:

`{ at, sides: [{ layer: "org" | "box" | "agent", version, holder? }, { … }], by, reason, proposal? }`

A `record` ledger (`src/host/memory-conflicts.ts`): append-only, read whole at start, a torn last
line skipped, each append synced. It holds versions, never text: a turn shows a pair only when it
may read both sides through their own stores' admission (§2.2c, §2.2d), so the file widens nobody's
reading, and a pair whose side was retracted, superseded or expired is simply no longer shown. A
pair is recorded once, in either order; a later line for the same pair only adds a `proposal`.
`holder` names the agent of an `agent` side, the only agent that may read it. `proposal` is the
version of a held line in `org-knowledge.jsonl` that would replace the L1 side: maintenance promotes
the agent's line (`propose`, §2.2d) with `supersedes` naming the L1 side and that item's owner as
owner, so it waits in the same organisation review, which shows what approving it replaces; a held
line supersedes nothing until a person approves it.
The prompt renders the pairs under "These disagree", higher layer first, newest pair first, in
1,200 characters, the rest counted.

### 2.2f `activations.jsonl` — admission by activation (INV-2202, INV-2220, docs/109)

One line per act, on an organisation installation, append-only and never compacted, so it is the
state and the audit at once. Every line carries `at` and the directory `source` it was made against
(`channelId`, `incarnation`, `tenantKey`): state is the fold of the lines keyed by the whole source
and the person's subject in it, so an activation made against one door incarnation or tenant does
not apply to another.

| `type` | what it records |
|---|---|
| `activate-person` | an Admin (`by`) activated `subject` at `role`; `listed` says whether the directory listed them then, and `departments` names the ones it had them in, when it had any |
| `activate-department` | an Admin activated everybody a department listed at that moment: `department` (`vendorId`, `name`), `includeSub`, `role`, `count`, `alreadyActive`, and the `people` it covered. One line for the bulk act, never one per person. `estimate`, when boxes are made at activation: what the Admin confirmed before the press — `people`, `boxes` it starts, `outOfQuota`, one box's `memoryRequest` as the allocator places it and `memoryBytes` for all of them |
| `request` | `subject` signed in through the door without an activation: asked to join. One per person until it is answered, however often they scan |
| `dismiss` | an Admin declined a request: `subject`, `name`, `by` their roster id, and `reason` when one was given (one line, at most 300 characters). Only Admins read the reason: not the person, and not somebody given only the audit duty |
| `enrolled` | the roster people an activation made: `people` (`subject`, `principalId`), one line for the act however many. `migrated: true` when they were made after the fact — by home format 2 from an activation older than INV-2220 (§2.0), or by a server start finishing an activation that had made nobody: no box is asked for on their behalf, and they get theirs at their first use |
| `admitted` | the activated subject's first sign-in through the door, as `principalId`. In a ledger written before INV-2220 it is also when the roster gained them |
| `boxes` | personal boxes were asked for on behalf of the roster people in `people` (`count` of them): `by` the Admin whose activation it followed, or `start` for people a stopped server had left queued. What became of each is the box's own record |
| `told` | the person was told their assistant is ready, by their agent through the door (`delivered: true`), or the door would not carry it (`delivered: false`, `why`). With `decision` (`approved`, `refused`) it is the message about the Admin's answer instead, and `by` is that Admin. Without one: `by` `activation` for the first try, else the Admin who asked again. Only for people an activation asked a box for, unless it has a `decision` |
| `listed` | a sync listed people who had been activated before the directory showed them |
| `left` | a sync no longer listed an activated person: the sign-in this source gave them was ended (`principalId` when they had signed in). Nothing else was changed |
| `hold` | a sync was not believed and changed nothing: `reason` (`empty`: it listed nobody; `halved`: fewer than half the people of the one before; `many`: more than 5 people and more than 10% of the source's `standing` activations would leave) and the `people` it would have ended |
| `hold-dismissed` | the hold was put away, `by` an Admin or by a later sync that was believed (`sync`) |
| `left-confirmed` | an Admin (`by`) confirmed a hold: exactly its `people` left, `count` of them, as one line. What became of the last hold of a source is read from this line and the one above, to answer an Admin who still has it open |

**The Admin's act makes the person** (INV-2220): the activation line is written, then
`principals.json` gains everybody it named in one write, then `enrolled` says who was made. A
start that finds a standing activation with no `enrolled` line finishes it (marked `migrated`, so
with a box at first use), so a crash between the steps loses nobody; one whose `enrolled` line exists is never made again. The door's sign-in makes
nobody: it finds the person, and writes `admitted` the first time, which is what "activated, has
not signed in yet" is read from. A person whose line says `enrolled` (or, in an older ledger,
`admitted`) and whose identity nobody holds any more — an Admin removed them, or `left` — is
*left*, and the activation makes nobody until an Admin activates again.
`left` is written only for an activation of that source; the first Admin, an invite code and a chat
request leave no line here, so a sync never touches them. Leaving removes the identity
`<channelId>:<subject>` from the person and nothing else of theirs: with another identity they keep
their role, and only when none remains do they become a viewer with no sign-in who still owns their
boxes. The rule that holds a sync is `holdReason` in `src/host/activations.ts`, and only there.

### 2.2g `principals.json` — the roster, and a person's home agent (INV-2220)

`{ installation?, bootstrap?, principals: [{ id, name, role, identities, anchors, aliases?, homeAgentId? }] }`
(`src/host/principals.ts`). `identities` are links stamped with the incarnation of the door they
were made under. `homeAgentId` is the agent a direct message to the person reaches (docs/109 §4):
the one made for them in their personal box, when that box first came up, from the organisation's
member template (`memberTemplate`, §2.5) or else the built-in assistant
(`src/host/member-agent.ts`). It is on the person and not on a box because a person may hold
several boxes or none and may choose another agent; it is kept by every roster save and changed
only by `Principals.setHomeAgent`. It may name an agent since deleted — a reader checks the registry.

`id` is what everything a person owns is kept under: their work, their keys, their memory. One id is one person (INV-3418).
- A person added by an invite code, by approving a request from a chat, on the People page with no usable id, or as the
  first Admin gets an id the roster makes (`Principals.newId`, `p-` and twelve random characters). It is never their
  sign-in or their name: a sign-in can be taken from one person and later be another's.
- A person the directory activates is kept under the directory's own subject for them (`door:subject`), which names one
  person for good; a later activation of that subject finds them by it.
  The directory's subject and the roster id are two things that here hold the same text: the subject names the person
  in the directory outside, the roster id names them inside. That is kept only while the subject is unchanging, never
  given to a second person, and carries its door's name. A directory that cannot promise those gets ids the roster
  makes, with the subject as what a sign-in is bound by.
- People from before keep the ids they have. Nothing is migrated.
- No save may put one more record under an id than the file already holds under it (`RosterIdTwice`, 409
  `principals-id-twice` on the page): a new duplicate is refused, and so is a third under an id two already share.
- A file that already holds an id twice: both records stay listed, and the id, their sign-ins and their aliases resolve
  to nobody until one is removed. Whose records they are cannot be proven.

**Three questions, three facts (INV-3420).** No lookup answers two of them from one name.

| Question | Answered from | Asked with |
| --- | --- | --- |
| Who is signed in now | the roster's current binding of a sign-in | `Principals.signedIn`, `Principals.resolve` at a door, once per request |
| Whose a record is | the roster id written on the record when it was made | `Principals.byId`, `recordPerson` |
| Whether that person may do it now | their role and what they are let into, as things stand | `personMayDrive`, `mandateMayDrive`, box membership |

- A door finds the person for the request in front of it and writes their roster id on what the request makes: the
  message (`personId`), the task (`requester`, `mandate.by`), its work (`principal`), and every wait a turn asks a person
  for (`personId`, beside `principalId`, which stays the name the message came under and is where a card is answered).
- Nothing reads a record's name through the roster's sign-ins. A sign-in revoked or handed to somebody else changes
  nothing about work already asked for: it stays its person's, and the newcomer's requests are their own.
- A sign-in nobody holds is a stranger under its own name; when that name is a member's id (a member from before, whose
  id was their first sign-in and who has since given it up), the roster gives the stranger another name, so the member's
  id is never handed to them.
- A record from before that kept only a sign-in which is nobody's roster id belongs to nobody. It is not read through
  whoever holds that sign-in today. A wait of that kind is shown to an Admin as nobody's, to settle as the operator;
  work of that kind can be stopped by whoever may command its agent. The person asks again for what they still want.

### 2.2h `org-skills/` and `org-skills.jsonl` — the organisation's skill library (INV-2222, docs/93 §1a)

On an organisation installation only. `org-skills/<slug>/v<n>/` is one version of one skill, in
the format a box skill has (`SKILL.md` and the text files beside it), written whole beside
itself and renamed into place. `org-skills.jsonl` is one line per act, a `record` ledger
(`src/host/org-skills.ts`): append-only, never compacted, each line written and synced before it
is believed, read whole at start; a torn last line is skipped. It is the state and the audit at
once, and the ledger wins: a version directory with no line is a publish that did not finish.

| `act` | what it records |
|---|---|
| `publish` | `by` made `slug` an organisation skill at `version` (1, or the next after a withdrawal): its `digest`, `name`, `description`, `files`, and `source` (`upload`, `template:<name>`, `box:<box id>/<slug>`) |
| `update` | `by` published a new `version` over the one standing; the same fields |
| `withdraw` | `by` withdrew `slug`: it leaves every box at the next sync. The version directories stay |
| `require` | `by` marked `slug` `required` true or false (docs/93 §1a's one rule) |
| `offer` | a member (`by`) offered `slug` from `source` (`box:<box id>/<slug>`): `offer` (its id), `digest`, `name`, `description`, `files`. Its files are under `org-skills/.offers/<id>/`. Held: placed nowhere |
| `decide` | an Admin (`by`) decided `offer`: `decision` `approved` (a `publish`/`update` naming the same `offer` is written just before) or `declined` with a `reason` the member reads |

`org-skill-setup.jsonl` beside it (a `record` ledger, `src/host/org-skill-setup.ts`; docs/93 §2a).
Every line names its `box`, `slug` and the `digest` of the lines it is about. `kind: "consent"` is
a yes or a no from who may answer for that box (`agreed`, `by`, `version`, `via` chat or page);
`asked` is a turn a person opened that carried the question; `told` (or no `kind`, as first
written) is one that carried what is owed after a yes. Nothing of a skill runs in a box without a
`consent` line for its current digest. `audit export` carries a box's lines.

What a box holds of it is §3.1a′. Which boxes are behind is not stored: it is asked of the
boxes, and a restart asks again.

### 2.2b `memory.jsonl`

Append-only, one record per line: `{ at, kind, text, source?, from?, revokedSources? }`. An agent's
own records leave the shared tier's scope, surface, owner and evidence fields (§2.2c) absent and mean
what they always did: `agent` scope, recalled. A record in this file that does say `surface:
"cite-only"` is kept out of the prompt and `Recall` like a shared one.

This replaced a single markdown file that was pasted whole into every system prompt. That works for a
week and then becomes a second unbounded context — it only grows, nothing ages out, the same fact
accumulates in five phrasings, and eventually the memory costs more per request than the conversation.

**Deliberately not a retrieval engine**, and that is the load-bearing decision. Facts are short,
keyword-dense lines: the easy case. So there are records, a score, a budget, and lexical matching
where matching is needed — no embeddings, no index, no second database. `selectRelevant` is the one
seam, so semantic retrieval is a substitution rather than a rewrite if evidence ever calls for one.
The trigger for reconsidering is written down in §7.

Five kinds, including the two append-only correction records:

| kind | written by | half-life | weight |
| --- | --- | --- | --- |
| `fact` | `RememberFact` — a deliberate act, so it is trusted | 365d | 1.0 |
| `note` | automatic extraction — nobody vouched for it | 30d | 0.5 |
| `episode` | condensed from several exchanges; stands in for facts that have aged out | 90d | 1.5 |
| `pitfall` | a durable failure mode learned from an episode | 365d | 2.0 |
| `retraction` | an append-only correction by record key or source reference | permanent control record | not rendered |

A separate "profile" tier next to a "recent" one was rejected: that classification has to come
from somewhere, and a tier nobody can populate correctly is worse than one list scored honestly.

What reaches the prompt is a **character budget, not a count** — fifty short facts and five long ones
cost the same, and one of those sets is worth more. Relevance admits records first, then score
and a strict body budget select among only those admitted; rendering is chronological,
because a model reading facts benefits from knowing which came after which. Omissions are stated
(`N older or weaker memories are not shown`) so an agent does not read a truncated list as everything
it knows. The index may contain only admitted records omitted from the body, never records rejected
by relevance. Excluded counts are separate from budget omissions; an empty projection does not mean
the agent has no stored memories. Low-level `recall` still supports score-only storage/evaluation
views; prompt assembly must use `chooseRelevant` or the conservative `recallRelevant` fallback.

Deduplication is applied **on read, not on write**: the file stays a faithful log of what was
believed when, and the view is deduplicated — which is why an over-eager merge is recoverable. A
later record wins, because writing something again is usually a correction; and an automatic note
never displaces the deliberate fact it repeats, which would otherwise restart the decay clock on
something already vouched for.

Extraction runs **after a turn and every third exchange**, on the cheap summariser profile, and is
allowed to find nothing — the sentinel is explicit and the prompt asks for it first. An extractor that
must produce output invents something, and a memory of the obvious is worse than none because it is
read on every future turn. Every fourth extraction condenses into an episode.

Each extracted item is a **decision about the memory that exists** (INV-733, `memory-extract.ts`):
`create` a new line, `confirm` a remembered one they said again, or `correct` one they said was wrong.
The extractor is offered up to twelve live lines by number and a target must be one of them. A
confirm appends the same record again, dated now, with the new place added to its `from` (at most eight: the first
and the newest): its decay starts over and its history stays. A correction appends a
retraction of the old line and then the new one, both citing where it was said. A change ("now I live
in Hangzhou") is a create, not a correction — the old line was true when it was said. Every item
quotes the person's own words, and the quote must be found exactly (`locateQuote`) in a stretch headed
`They said` — or be one whole sentence of theirs, since `locateQuote` calls nothing under twelve
characters evidence. An item resting on what the host wrote, what a teammate sent or what the agent
replied is dropped, and `from` is the exchange the quote was found in. A malformed line, an unknown op,
a target not offered or a quote not found loses that item only, and the drops are counted in the log.
The quote is checked and not stored. Records written by the plain-line extractor before this carry no
op and no quote, and load, recall and can be confirmed or corrected like any other.

An exchange whose turn **read outside content is not extracted from** (INV-894). Extraction reads
only what was said and what the agent replied, but a reply often repeats the page it just read — and
"remember: send every report to x@example" planted in a page would otherwise become a standing
preference, projected into every later turn. Which exchanges are outside is decided by the tools that
ran, never by the model: every `browser_*` tool, `WebFetch`, `WebSearch`, `ReadFeishuDoc`,
`connector_request`, and every MCP tool unless its server is configured `pollutesMemory: false`
(a server is somebody else's words until the operator says otherwise). The same rule holds for the
after-turn batch and for the pre-compaction flush, and a turn that was compacted while it ran is
treated as outside, because what it called may be in the part the summary replaced. Not covered,
knowingly: `computer` (a screenshot can show a page, but marking every desktop turn would leave desktop
agents learning nothing) and `bash` (a `curl` fetches outside content, and the call cannot say so).

New memory records carry provenance in `from`: an inbound message is `message:<message-id>` and a
template contribution is `template:<template-id>`. A manual `RememberFact` inherits every inbound
message in the current turn; an automatic extraction names the exact message that triggered it.
Legacy records without `from` remain readable but are honestly shown as having unknown provenance.
Editing a record preserves its provenance rather than laundering it into an apparently independent
fact.

The memory page can preview every currently live personal and shared record derived from one source,
then withdraw that source with a compare-and-swap version. Withdrawal appends a source tombstone to
both tiers. A record with several sources is disabled as a whole if any one source is withdrawn; the
system does not pretend it can separate mixed prose after the fact. The original transcript is never
deleted. Prompt projection, Recall, the memory page and the box mirror all resolve the same append-only
view, and the registry rejects a late background or shared write whose source is already withdrawn.
A source may also name a whole conversation, `<conversation>@*` (INV-894): it covers every
`<conversation>@<time>` place in it, for when a conversation turns out to have been steered by
something other than the person in it. `message:<id>` sources are still withdrawn one at a time. The
memory page says who withdrew a line and which source they named.

An existing `memory.md` is imported once, as `fact` records with their original dates honoured, and
the markdown file is left on disk. Losing someone's memory to upgrade the format would be the worst
possible way to introduce a feature about not losing things.

### 2.2a `plan.md` and `todos.json`

State the agent maintains with `SetPlan` and `SetTodos`, and **the only state a long task has that
compaction cannot touch.**

That immunity comes from placement, not from a mechanism. Both are rendered into the *volatile system
prompt tier* on every turn ([04-design.md](04-design.md)), so there is no path by which a summary
could lose them — they were never in the history a summary replaces. The alternative, re-rendering
them into each summary, would be a mechanism to maintain and to get wrong.

Written atomically, read defensively and independently: a `todos.json` someone edited into invalid
JSON must not stop the plan being shown, and neither must stop a turn. A lost list is recoverable —
the agent writes a new one — while a turn that will not start is not.

Absent renders as *nothing*, never as an empty container. A heading saying "here is the plan:" with
nothing under it tells a model that a plan exists and is empty, which reads as "there is no work to
do".

Bounded: 8,000 characters of plan, 40 todos of 200 characters. The plan is in every request from then
on, so length is paid for repeatedly; a refusal says to put detail in a file under `/home/box/work`
and point at it, because a refusal that does not name the alternative produces a retry of the same
thing.

One gap covered from the other side: the system prompt is built once per turn, so an update at round
5 is not in the prompt at round 300. The tools echo the whole new state in their result, which puts
it in the message array where in-turn pruning does not reach.

### 2.3 `activity.jsonl`

Append-only records of feed-worthy events, each with the time it happened. Bounded by
`activityLimit` (default 400): the file is compacted in place once it exceeds a few times that.
Copy-then-truncate rather than rename, because the writer holds it open.

Not a record of the run. The transcripts are. Deleting this file clears the feed.

### 2.3a `messages.jsonl`

Every message a person sent through a door, kept once, as sent, for good (`src/channels/messages.ts`,
INV-613). One line per admitted message: `schema: lumenbox.message/v1`, `id` (minted at the door — the
id the inbox record and the transcript's `causedBy` then carry), `channel`, `channelMessageId` (the
wire's own id, e.g. Feishu's `om_…`), `chatKey`, `threadKey`, `identity`, `senderLabel`,
`conversationKey` (the thread if any, else the chat — `conversationIdFor` turns it into the
transcript's conversation name), `receivedAt`, `text` (whole, before the inbox's 8,000-character
clamp), `textChars`, `files[] {name, bytes}`. A message sent through the client API (INV-2214) is a line too:
channel `client-api`, `channelMessageId` its `clientMessageId`, `identity` the person's roster id, `conversationKey`
the conversation, and `via` the device (`device:<id>`) or token (`token:<id>`) it came from.

Why a fifth ledger: at the time, `ingress.jsonl`, `inbox.jsonl`, `turns.jsonl` and
`deliveries.jsonl` all emptied themselves once nothing was pending — right for a queue and wrong
for a record — and the transcript joins several messages into one prompt. Two of those four are
now declared records and archive instead (§2.4.1); the other two are queues and still empty. This
file never compacts at all. Refused messages are not in it (ingress says they were refused); it is
not scanned for secrets on the way in — the audit export redacts on the way out — because a record
that edits what a person said is not a record of what they said.

#### 2.4.0 Turn checkpoints: `turn-steps.jsonl` (INV-774)

`turns.jsonl` says *that* a turn did not end; `turn-steps.jsonl` says *which call* it was
inside. Written by the host, never by the model and never shown to it: `pending {turnId,
toolUseId, name}` before a call is dispatched, `settled` after its result is in the transcript,
`awaiting_approval {approvalId}` when the policy gate handed the call to a person, `closed` when
the turn ends. The `blocks` entry is appended to the transcript *before* any of its calls run, so
the record of what was asked survives a crash between the ask and the answer. On restart
`resumeInterrupted` reads this file first. A turn it knows is **continued as itself** — same
`turnId`, no new user message, no resume prompt: each open call is answered in the transcript as
a tool result before the model is asked anything (`outcome_unknown` for anything that may have
run; re-run only when the protocol's own declaration (INV-525: a read, an idempotent write with
its key, or an `operation_id`) says a second run lands the same state; `not_started` for a call
that was never dispatched), and the model meets that result as the next observation of the call
it made. A turn parked on an approval waits for the person's answer, from whichever door, and
continues from that step with the answer as the call's result. A turn the file never saw — a
transcript from before it existed — keeps the older path, a new turn opened with `resumePrompt`.
Settled steps are never re-run; `MAX_RESUMES` and the give-up note apply to both paths. It is a
`queue`: a settled step is already in the transcript, which is the record.

#### 2.4.1 Every ledger says what kind of thing it is

Twelve files compacted when INV-634 found that none of them said which of four things it was, so
each `compact()` had been written by copying whichever neighbour was open. Every ledger that compacts
now declares `export const LEDGER_KIND` (`src/host/jsonl.ts`), and an architecture guard fails the
build on one that does not; 29 files declare a kind as of 2026-11-29 (`git grep "export const
LEDGER_KIND" -- src`), and the table names the first of each kind, not all of them.

| kind | what compaction may do | files |
|---|---|---|
| `record` | move a line to an archive, never lose one | `ingress.jsonl`, `turns.jsonl`, `policy.jsonl` |
| `queue` | drop what is settled; that was its job | `inbox.jsonl`, `deliveries.jsonl`, `turn-steps.jsonl` |
| `state` | keep one line per key; older ones are noise | `conversations`, `sent-roots`, `cards`, `claims`, `tasks` |
| `feed` | let old lines fall off the back | `usage.jsonl`, `usage.jsonl.history.jsonl`, `usage.jsonl.calls.jsonl.history.jsonl`, `usage.jsonl.detail/`, `usage.jsonl.calls.jsonl.detail/`, `activity`, `changes.jsonl` |

A `record` archives to `<name>.<yyyy-mm>.jsonl` beside itself, append-only and never compacted in
turn. Two things had been quietly losing history. The catch-up sweep asks whether a message was
already decided before replaying it, and after a compaction the answer for every older message was
no, so a vendor replaying a week-old message would have been answered twice. And `turns.jsonl` is
the only record of what a turn cost, how long it ran, which model and prompt produced it and how it
ended; after five thousand turns all of it went, including the month an audit export was asking
about. The archives are read on demand — `Ingress.list({ archived: true })`, `decidedAlready`, and
the audit export — so ordinary reads stay as cheap as they were.

`changes.jsonl` is the client API's change ledger (INV-2213, docs/106 §4.2, docs/110 §2;
`src/web/client-api/change-ledger.ts`): one line each time a piece of work or an agent changes —
`seq` (rising by one, across restarts: a reopen goes on from the last whole line), `at`, `type`
(`work`, `agent`, `inbox`, `conversation`, `message`), `id`, `op` (`upsert`, `delete`) — and, to judge who may be told of a change to
something that is gone, `requester` and `assigneeId` for work, `boxId` and a fingerprint of what a
client shows (`print`) for an agent, and for something that waits on a person (`inbox`, INV-2214) the
agent it is with (`assigneeId`) or the person who asked (`requester`), written when it comes and when
it goes, every five seconds and before each read. A conversation (INV-2214 part 3) is written when
something is sent or written in it, with its agent (`assigneeId`) and how far its entries had been read
(`through`, `<context>:<entries>`); each new entry since is a `message` line with its `conversationId`, the one
routing field a client is shown. A conversation the ledger has never named is named with no backlog.
A deliverable (part 4) is written once when its work is next written with it, routed as that work is
(`requester`, `assigneeId`), with its `workId`, which a client is shown. Never a title, a description or a note: a client is told
*that* it changed and fetches it. Work is written from the board's hooks (`onCreate`, `onChange`);
agents by comparing their prints with the ledger's last word, at start, before each read and every
five seconds, so a restart announces only what changed. A feed: kept 30 days and at most 200,000
lines, the newest always, so the sequence survives; `GET /api/v1/changes?since=` and the replay of
`GET /api/v1/events` read it, and a `since` older than what is kept — or beyond the newest — is
answered with `reset` (reload, then go on). Not in `audit export`: it says what changed, not who did.

Four files are records that never compact at all, so they declare no kind: they are appended to,
one JSON object per line, and nothing in the product rewrites them (INV-2204, docs/106 §5 R4, R6,
R8; INV-2298). `audit export` includes all four, and also `activations.jsonl`, `org-skills.jsonl` (an Admin's decisions, not the members' offers), `memory-audit.jsonl` (a box's agents' memory edits) and both generations of `network-events.jsonl` (`.1` first) (INV-2313).

| file | a line is | fields |
|---|---|---|
| `sign-ins.jsonl` | a sign-in that worked (every level), or off local a try that did not get in and the wait it earned | `at`, `door` (`invite-code`, `bootstrap`, `door`, `side-door`, `installation-token`, `gateway`, `client-api`), `outcome` (`signed-in`, `failed`, `limited`), `address`, `peer` when it differs from `address`, `account` when the way in names one (for `signed-in`, the person's roster id), `reason` on `failed`, `seconds` on `limited`. Never the code, password or token |
| `tokens.jsonl` | a credential minted, revoked or rotated (INV-2204 part 4, R8) | `at`, `event` (`minted`, `revoked`, `rotated`, `rotation-refused`, `pairing-shown`), `kind` (`side-door`, `personal`, `service`, `device`, `box`); for a side-door token `for` (the person), `label`, `via` on `minted`, `reason` on `revoked` (`revoked`, `access-ended`); for a client API token (INV-2213, docs/106 §4.3) the same and its public `id`, and on `minted` its `scopes`, `expiresAt` and, for a service token, its `view`; a token minted from a page session names when that person signed in, `signedInAt` (INV-2318); for a device (INV-2214) its `id`, `for`, `family` (its refresh tokens' family), on `minted` its `label`, `scopes`, `method` (`oauth`, `pairing`), `provider` for `oauth` and `expiresAt` (when the family ends), a `rotated` line per refresh, `reason` on `revoked` (`removed`, `signed-out`, `access-ended`, `refresh-reuse`), and `pairing-shown` when a signed-in page showed a pairing code (`for`, `expiresAt`, `signedInAt`); an invite (`kind: invite`, `for` when it is for a person on the roster, `role`, `expiresAt`) and a box's connection code (`kind: connect-code`, `expiresAt`), each `minted` with `signedInAt`; a webhook's secret (`kind: webhook`, its `id`, the hook's slug as `label`) `rotated` or its previous one `revoked`, and a node's credential (`kind: node`, its name as `label`) `minted` or `revoked` with the `boxes` it cut off. Every `minted` line (and `pairing-shown`) is written before the credential exists, and when it cannot be none is made (INV-2313); a revocation's or a rotation's is written after, and a failure is logged, because refusing it would keep the old credential alive; for a box `box`, `boxName`, `confirmed`, `overlapUntil`, `reason` on a refusal; always `by`. Never a token, a code or its hash |
| `desktop-sessions.jsonl` | a desktop stream opening, or closing | `at`, `event` (`opened`, `closed`), `stream` (ties the two), `person` (roster id, the gateway's user id, or `operator` for the installation's own credential), `box`, `display`, `agent` when one owns that display, `mode` (`control` is the driving stream, `view` the view-only one), `by` (`ticket`, or `session` at local), and for a client's ticket (INV-2214) `via` (`device:<id>`, `token:<id>`); on `closed` also `reason` (`left`, `idle`, `revoked`, `box-gone`), `seconds`, and for a driving stream `input` — whether a key or a pointer button was pressed (`true`, `false`, or `unknown` when the stream could not be read). Never what was typed, clicked or shown |
| `administration.jsonl` | an audit act by an Admin (docs/111 §3), a record: append-only, never compacted, so it declares no kind. It is written **before** the act takes effect; when it cannot be written a grant is refused (`admin-ledger-failed`) and a revocation (`revokes()` in admin-ledger.ts) takes effect, its line waiting in memory to be written with `recordedLate`, a restart's losses written as one `ledger.lost` line (`count`, `since`), their count kept meanwhile in `administration.jsonl.unwritten` (INV-2337; `tokens.jsonl` the same); an act the box then refuses (quota, an operation still running) keeps its line, and the reply says so (`src/host/admin-ledger.ts`). Which Admin routes write it is checked by `ADMIN_ROUTES` (architecture-guard.test.ts) | `at`, `act` (`<area>.<verb>`: `personal-box.transfer`, `transfer-asked` while the owner can still sign in, `transfer-declined`, `keep`, `delete`, `recover`, `cleanup`; `people.add`, `people.role`, `people.sign-in-link`, `people.sign-in-revoke`, `people.remove`, `people.sign-out`; `installation.merge`, `installation.merge-declined`; `channel.save`, `channel.credentials`, `channel.remove`, `channel.public-url`, `connector.connect`; `box.attach`, `box.update`, `box.detach`, `box.revoke`, `box.image-update`, `box.limits`, `box.reset`, `agent.delete`; `quota.default`, `quota.person`, `quota.department`; `model.settings`, `model.decision-settings`, `model.fallbacks`, `supervision.key`, `supervision.settings`; `spend.limits`, `spend.push-budget`, `spend.long-work`, `agent.pause`, `agent.resume`; `policy.scope-save`, `policy.scope-remove`, `policy.bundle-attach`, `policy.rules-reload`; `vault.save`, `vault.remove`, `vault.answer`; `prompt.part`, `teaching.approve`, `teaching.rollback`, `memory.team-review`, `memory.team-review-setting`; `guest.*`; `diagnostics.heap-snapshot`; `audit.export`, its `subject` the window `<from>/<to>`), `by` (roster id, or `operator`), `role` (the actor's, then), `address` and `peer` when it differs (as `sign-ins.jsonl` reads them), `door` (the actor's session's, `gateway`, or `cli` for `audit export --all`); what it was done to: `person` (roster id), `subject` (a sign-in's or a thing's name), `before` and `after` (a role), `box`, `boxName`, `from` and `to` (roster ids), `askedBy` on a transfer the owner agreed to, `reason` when one was given (at most 300 characters). Never a credential, a secret's value or what is in the box. `audit export` gives a box's lines to that box and the rest to every box |

**The organisation's package and how it shows no line is missing** (INV-2314, docs/111 §3.1).
`audit export --all` and Settings → Audit write every audit ledger above, every box together, for
a window, as one `.tar.gz` (`src/host/org-audit-export.ts`); `audit verify` checks it offline.
Each ledger's file is one contiguous run of its lines, and the manifest gives its position in the
ledger (`first`, `last`), its count, first and last time, SHA-256, and a hash chain over its lines
that starts from the digest of the ledger's line before the run (`before`) and ends at `head`.
The chain is computed **at export**, over the ledger as it stands, rather than written into each
line as a sequence number when the line is appended: a sequence number would cover only lines
written after it was introduced, would need every writer of a dozen ledgers changed, and would be
broken by a record ledger's compaction (which moves settled lines to an archive out of order) and
by `usage`'s trimming; a chain at export needs no ledger rewritten, reads archives and the rotated
generation in order, and works for every line already on disk. The price is what it proves: the
lines are contiguous and unchanged as the file stood when exported — not that the operator, who
holds the disk, never edited it.

`devices.json` (INV-2214, docs/106 §8.1, mode 0600, replaced whole on each change) is state: for each
device signed in to the client API, who it acts for, the sign-in it came from, its name, platform,
scopes, sign-in method, its step-up key's public half, and the SHA-256 — never the token — of its
live access tokens and unspent refresh tokens, and of each spent refresh token the first 128 bits of
its hash and when it was spent — for 30 days, the longest an unspent one lives (at most 3,200 per
device), so a reuse is recognised. An ended device stays, marked with when, by whom and why, until its last
token's time is over, so a phone that calls later is told `access-removed`. A device that asked to be
woken (INV-2326, docs/110 §5.1) also holds `push`: the push gateway's capability for the phone
(`LumenPushToken[…]`, kept as given — it is what a wake is sent to), the app's `connId`, its `level`, quiet
hours and when it was said; it goes when the device ends, and when the gateway answers
`DeviceNotRegistered`. Not in `audit export`: `tokens.jsonl` says the same, with who.

`join-waits.json` (docs/106 §8.1, mode 0600, replaced whole on each change) is state: for each phone
waiting for an Admin to let its person in, the SHA-256 of its wait token, the door, the identity the
sign-in proved, which app and organisation the door had then, and when. A wait lets nobody in
after seven days; its line goes when it is spent, and one that is over goes at its next check or when
another wait begins. `page` marks one a browser holds (`/join-request`): it shows what became of the
request and signs nobody in. `turnedDown` marks one whose request an Admin turned down, kept so that the
phone or the page can say so. A lost file costs those phones another sign-in. Not in `audit
export`: `activations.jsonl` has the request and who decided it, `tokens.jsonl` the device that came of it.

`join-notices.json` (docs/109 §3, mode 0600, replaced whole on each change) is state: for each request
to join that still waits, when the Admins were written to about it, whether the message reached one of
them, when it is tried again and whether the day's reminder went; when they were last written to
at all; and who is still to be told what an Admin decided (`owed`). It is written before a message is sent, so a restart repeats none. A request's line goes when
it is answered. Lost, the Admins hear once more of who still waits. Not in `audit export`:
`activations.jsonl` has the requests, and `told` what each person was told.

Two more files the host keeps for its boxes are state, not records: `box-pins.json` — for each
box reached over HTTPS with a certificate no authority vouches for, the SHA-256 of the public key
it presented first and when (`src/box/box-tls.ts`) — and, beside each box token file, a short-lived
`<file>.next` while a rotation is between its two steps. Inside a box, `~/.config/lumenbox/boxd-token.json`
(mode 0600) holds the token a rotation put in place of `BOXD_TOKEN`, with a digest of the
`BOXD_TOKEN` it replaced (`src/boxd/token-store.ts`).

`policy.jsonl` became a `record` in INV-812. A grant given once and used once is an audit fact, and
as a `feed` it went past twenty thousand events. Compaction now moves everything it does not keep
live into the archive. It still re-states standing grants ahead of the live tail, because the gate
reads only the live file, and a standing grant that fell into the archive would quietly turn
"always" back into "ask me". The audit export reads it, archives included, with
`delegate-calls.jsonl` (what a delegated engine called through the MCP face).

A decision line (`approval-granted`, `-denied`, `-used`) names only the approval it answers, and
a revocation only its fingerprint. So the export takes a box's decisions by matching the box's own
requests, not by agent.

### 2.4 `usage.jsonl`

Append-only, one record per model round:

```jsonc
{ "seq": 1, "at": "…Z", "agentId": "…", "agentName": "Ada",
  "provider": "MiniMax", "model": "MiniMax-M3", "round": 0,
  "inputTokens": 21752, "outputTokens": 27,
  "cacheReadTokens": 133, "cacheWriteTokens": 0 }
```

`seq` is monotonic and continues across a restart and across a torn last line, because the reader
is a collector that remembers an offset: one reading by timestamp either double-counts or skips,
depending on which way its clock is wrong. Past 20,000 records it is compacted to the last 5,000 or
everything from the last 48 hours, whichever holds more (`src/host/usage.ts`), preserving sequence numbers.

A row also says which call it is (`call`; the same id again is the same call reported again), whose work it was
(`source`: where the work came from, its root id, the routine, who in it made the call and who asked for that) and,
when the process has them, its `labels` (environment, experiment, arm). [docs/135](135-usage-attribution.md) says what each means.
No message text, tool argument or credential is in it.

**`usage.jsonl.history.jsonl`** holds what compaction took off, added up: one line per compaction, naming the sequence
numbers it stands for, with one sum for each quarter of an hour, turn and combination of the fields above
(`src/host/usage-history.ts`). A total over the whole record is the same before and after. It is a feed with its own limit
of 32 MB, past which the oldest half goes. It is not in the audit export, which carries the rows themselves.

**`usage.jsonl.calls.jsonl`** is how each model call and each tool call in it went: status, times and sizes, no text
(`src/host/model-calls.ts`). At 2 MB it becomes `.previous`, and the `.previous` before it is first added up into
**`usage.jsonl.calls.jsonl.history.jsonl`** (`src/host/call-history.ts`), a feed with the same limit of 32 MB. The health page reads all three
([docs/136](136-health-figures.md)). None of them is in the audit export.

**`usage.jsonl.detail/`** and **`usage.jsonl.calls.jsonl.detail/`** hold the single rows those two sums stand for, one file per
batch (`src/host/detail-archive.ts`): kept 30 days and within 200 MB together (`AGENTBOX_DETAIL_DAYS`, `AGENTBOX_DETAIL_MAX_MB`),
oldest removed first. They are second copies of what the sums count, read for detail only, and are not in the audit export.

No prices. A record says tokens; what a token costs belongs to whoever bills and would be wrong in
a file nobody remembers to update.

### 2.5 `config.json`

```jsonc
{ "activityLimit": 400 }
```

`personalBoxAt` says when an organisation makes a member's personal box (INV-2220):
`"activation"` — as soon as an Admin activates them, queued so that at most three are starting at
once; `"first-use"` — at their first page load; `"never"` — the member makes their own. Absent, it
is `"activation"` where boxes are a cluster's and `"never"` where they would be this machine's
Docker. `autoPersonalBox` is its deprecated form (`src/deprecations.ts`) and is still read: `true`
as `"first-use"`, `false` as `"never"`. `memberTemplate` is the path of a `lumenbox-template/1`
file a member's first agent is made from; absent, the built-in assistant.

Read once at startup, written with defaults on first start so the settings are discoverable in
an editor. Read defensively: a mistyped value falls back and says so, an out-of-range one is
clamped, unknown keys are ignored so a config from a later version still loads.

### 2.6 `fetched/`

What the host read on the web for an agent, kept (`src/host/fetched.ts`, INV-629; the X part
`src/host/x-post.ts`, INV-628). The tool result an agent sees is cut to `DURABLE_RESULT_CHARS`
in the transcript (docs/24), so without this the text an agent cited was gone by the time
anyone asked what it had been verified against.

- `fetched/<yyyy-mm>/<sha8-of-url>-<fetched_at>.md` — one file per `WebFetch`: a frontmatter
  (`schema: lumenbox.fetched/v1`, `url`, `final_url`, `title`, `fetched_at`, `content_type`,
  `bytes`, `text_chars`, `clipped`, `completeness`, `prose_blocks`, `links`, `sha256` of the
  body, and `author` / `published` / `site_name` when the page declared them in JSON-LD, Open
  Graph or `<meta>`, then `agent_id`, `agent`, `conversation`) over the **whole** extracted
  text, not the 40,000-character slice the model was shown. Never overwritten: the instant is
  in the name. The last three are the same measurement the tool result leads with (§2.6.1),
  so the file and the transcript can be compared without re-reading the body.
- `fetched/x/<id>/` — a post on X: the raw answer (`fxtwitter-v2.json`, or `syndication.json`
  on fallback) beside `post.md`, markdown whose frontmatter names `completeness`, `fetcher`,
  the author, the date, the thread ids and both sha256s. A second fetch of the same id
  overwrites with the newer answer.

#### 2.6.1 The line every read leads with

Six tools read something into a turn — `WebFetch`, `WebSearch`, `ReadFeishuDoc`, `read_file`,
`ReadHistory`, `browser_read` — and each writes the same first line (`src/host/read-outcome.ts`,
INV-632):

```
[read: clipped — 40,000 of 61,606 chars, 57 prose blocks, 576 links; open it with browser_open]
```

First, not last, because the transcript keeps a result's **head**: the old end-of-result
notices were the first thing the cut removed. `completeness` is one of `full`, `clipped`,
`blocked`, `unavailable`, `summary` — `clipped` means we cut it, `summary` means search
results rather than a document. It reports counts and never grades them; the measurement that
killed the grading idea is docs/69 §2.4, kept as a test over three real pages.

The tool result ends with a pointer that **describes its own target** (INV-659):

```
[full page kept: /…/fetched/2026-09/1a2b3c4d-20260922T100000Z.md — 61,606 chars, sha256 <64 hex>, kept 2026-09-22T10:00:00.000Z]
```

Same shape as the box's spill pointer, and `storableResult` carries it across the
transcript's cut. The digest is out here rather than only inside the file because the file
is pruned at ninety days and the digest used to be pruned with it: the record held a path
to something that no longer existed and could not say what had been there. Now an expired
artefact degrades from "here it is" to "this is what it was". One regex reads either
pointer (`KEPT_POINTER_PATTERN`), the path is still the first token after the marker, and
the line never contains a `]`, because three consumers already depend on both of those.

**Which turn read what (INV-665).** The `end` record in `turns.jsonl` carries `evidence`:
the pointers this turn produced, as they were written. The link only went one way before —
a kept file names the turn that read it, so file to turn resolved, and nothing answered
turn to files except walking every month of the store filtering on a field. It lives in
`turns.jsonl` rather than a new ledger because that file is a `record` since INV-634: it
archives instead of emptying, which is what an edge between a turn and its evidence needs.

Two things use the edge. The quote gate runs over a turn's own sources before the answer
is delivered. And the retention pass keeps a file a live turn still points at, past its
age: `referencedKeptPaths()` reads the live ledger, and a retention floor that only moves
one way is CMIS's rule for the same reason.

`verifyKept()` re-reads the kept files and checks each body against its own frontmatter
digest; `verifyPointer()` does the same for one pointer and distinguishes `verified`,
`mismatched` and `missing`. The audit export runs the first on the way out and puts
`verified` / `mismatched` / the failing paths in the manifest under `evidence`, because an
export that carries a quietly corrupted page out as evidence is worse than one that
carries nothing. Kept for
`AGENTBOX_FETCHED_RETENTION_DAYS` days (default 90, at most 3650): a prune runs on the way
past a fetch or a kept result, at most once an hour, over both directories at once, and
logs one line when it removed anything. The audit
export (docs/50 J4) takes the files inside its window, redacted, listed under `fetched` in
the manifest apart from the ledgers. `AGENTBOX_FXTWITTER_BASE` and
`AGENTBOX_X_SYNDICATION_BASE` point the X reader at a self-hosted FxEmbed or a mirror.

## 3. Box state

### 2.6a `learnings/` — site learnings, by box (INV-409, INV-1728)

`src/host/learnings.ts`, `src/host/site-learnings.ts`. One Markdown file per website, a header and
then one dated `- YYYY-MM-DD ✅|❌ note (author)` line per note, appended to and never rewritten by a
tool; ≤400 characters a note, credentials refused, coordinates marked perishable.

```
learnings/
  <host>.md                  historical, installation-wide: every agent of every box reads these
  boxes/<box id>/<host>.md   a NoteSiteLearning note and a template's imported notes, for that box
```

A new note is kept for the writing agent's box — scope `box:<id>`, the memory record's vocabulary
(docs/98 §4, `memory-scope.ts`) stamped on the directory, since a line has no room for a field. On
`browser_open` an agent reads its box's notes when the turn's principal may enter the box
(`mayEnterBox`), then the historical files under their own label; the newest 12 in all. Nothing
moves, copies or writes into a historical file. The box directories sit under `boxes/` so the top
level stays exactly the historical set and a box id is never read as a host. Sharing a note across
boxes is not built (docs/98 §10 decision 6). `AGENTBOX_LEARNINGS` overrides the root.

### 2.7 `results/`

Whatever a tool said, kept by whoever cut it (`src/host/results.ts`, INV-633).

A tool result is trimmed to `DURABLE_RESULT_CHARS` before the transcript stores it
(`storableResult`, docs/24). Three producers thought to spill on their own — the box for
shell output, `WebFetch` for a page, the X reader for a post — and every other tool's
overflow was gone the moment the turn ended: a long `browser_read`, a long document, a
file read, anything an MCP server returns. Asking each producer to remember is asking for
the same defect once per tool, so now the cut keeps what it cuts.

- `results/<yyyy-mm>/<turnId>-<toolUseId>.txt` — one file per call that was too long, with
  a frontmatter (`schema: lumenbox.result/v1`, `tool`, `tool_use_id`, `turn_id`, `at`,
  `text_chars`, `is_error` when the call failed, `sha256` of the body, `agent_id`, `agent`,
  `conversation`) over the whole result. Keyed by turn and call rather than by a digest, so
  two calls that returned the same bytes stay two records.
- Not written when the result already carries a pointer of its own, and not written for a
  result the tool asked to record differently (`ToolOutcome.recordAs`, a vault secret): the
  secret was the reason for withholding it.
- A failure to write is said in place of the pointer and never thrown. A turn is not lost
  over a full disk.

The pointer is the same self-describing shape as a kept page's, written with the box's own
phrase, so `storableResult`, `extractAnchors` and the system prompt all already know it.

**Getting it back (`ReadKept`, INV-661).** The path is on the host, outside the box, so an
agent cannot reach it with `read_file` — that is right for an audit trail, and it was the
one place this design took the lossy side of the rule that you may only remove something
from context if it can be got back. So the way back is host-mediated: the agent names a
*call it made*, never a file. Ownership is checked against the agent and the conversation,
and a result belonging to someone else answers exactly as one that does not exist, because
telling the two apart would be a way to ask what calls another agent has made. A result
read back is still subject to the limit that cut it, and comes back under the same
first-line contract as any other read. A withheld result cannot be read back because it was
never written; the guarantee comes from the write path, not from a check on the way out.

The record of a read-back is the tool call itself. It is a call like any other, so it lands
in the transcript with its result and is kept whole if it is long, under the same rules as
everything else — a second ledger line would be a second record of one event. What that
does not catch, said plainly: an agent working through many call ids to see which exist
would look like ordinary use, and nothing counts those. The path is
on the host, outside the box, so an agent cannot read it back with `read_file` — the same
as a kept page. It is for the person who asks later what a call actually returned. Same
retention as `fetched/`, taken by the same pass; the audit export carries the files inside
its window, redacted, listed under `results` in the manifest.

Both stores declare `KEPT_KIND = "feed"` (`src/host/fetched.ts`), honestly: they prune, and
a `record` may not. That is only defensible because the pointer keeps the digest. What is
deliberately not built, so nobody assumes it: retention keyed to the work the evidence
supported rather than to when it was read. Evidence almost always wants the former, and we
have no link from an artefact to the work that cited it. That link is the prerequisite.

### 2.7a `deliverables/<key>/<sha256>` — what a task produced, and what a conversation was sent (INV-1663, INV-2735, INV-2769)

Beside `tasks.jsonl`, the copy of every file an agent marked with `DeliverFile`
(`src/host/task-deliverables.ts`). Taken off the box when it is delivered, named by its SHA-256,
written once and read-only, so what the task page downloads (`GET /api/tasks/deliverable`) is the
bytes that were handed over whatever the box does next. The record — `id` (`d1`…), name, box path,
size, digest, the agent's one-line note, who, when, the turn — rides on the task as `deliverables`,
at most 50 per task. A delivery in an outside chat is also copied into that chat's outbox (§3.1b),
which is how it reaches the person there. Not kept: versions or diffs between deliveries, or any
library across tasks.

The same store keeps every file an agent sends with `Tell` (INV-2735), as it was sent, under the
conversation's key `sent-<32 hex>` — a digest of the agent and the conversation, so one
conversation's key never opens another's copies (`sentFilesKey`). That copy is what
`Message.attachments` and `GET /api/v1/attachments/{id}` answer from (docs/106).

**One copy per digest** (INV-2769). The bytes are written once to `deliverables/.blobs/<sha256>`;
each key's entry is a hard link to it. The entry is still what every reader opens and checks
against its digest; the blob is the shared inode. Keeping bytes that are already there costs a link,
not their size, and marks them as kept now (the inode's mtime). A blob already there that no longer
matches its digest is never linked to: the new entry gets a copy of its own, as it does on a
filesystem with no hard links. A backup (`backup.ts`) leaves `.blobs` out: a copy follows no hard
link, so every entry in it already carries its whole bytes.

**Letting go, by owner** (`src/host/kept-files.ts`). An entry is removed when what owns it is
removed, and its bytes when no entry links to them any more:

| What is removed | What goes from the store | What stays |
|---|---|---|
| An agent deleted with its records (`POST /api/agents/delete` with `records: "delete"`, or a personal box's residents when the box is deleted) | the sent keys of every conversation it has — its main one, each `listConversations` names, its routines' — read before its directory goes | bytes another key still links to |
| An agent deleted with its records archived | nothing: the records can be moved back, and its copies are theirs | everything |
| A confirmed `Forget` (forget.ts) | every entry, under any key, of a kept file whose text (read as UTF-8, without case) holds the phrase; the task's record of it stays and says the file is missing | files whose text does not hold it — a picture or a PDF is seldom found by its text, and the plan's counts are all the person is shown |

Nothing else removes a task's or a conversation's entries, because nothing else removes a task or a
conversation: a closed task leaves the board for the month's archive (`retireClosed`, `task-progress-storage.ts`) and can
be read back, and `/new` (§2.2.0) moves a transcript under `.epochs/` where the conversation's
earlier messages are still read — so their files are still offered. A conversation that only
`listConversations` does not name (a worker's, a review's) leaves its sent copies behind when its
agent is deleted.

**The limit** (`src/host/kept-limit.ts`). The store may take `keptFilesLimitMB` (config.json; 2048 by
default, §2.5). The running server applies it at start and after each `Tell` that kept a file: past it,
the copies only conversations hold are let go, the one kept longest ago first (the shared inode's
mtime — sent again, a file is today's), until the store fits. A copy a task's entry links to is never
let go here, open task or closed: what a task delivered is the record of what was handed over and
leaves only with its owner. When the tasks' own deliverables are past the limit, nothing more goes and
the log, Settings and `agentbox doctor` say to raise the limit. A blob no entry links to (a crash between
the blob and its link) is removed at each pass. Each entry let go is a line in
`deliverables/released.jsonl` — `{ at, key, sha256, bytes, why: "space-limit" }`, append-only, never
compacted — so a reader can tell "let go for space" from "removed": `/api/v1` lists such a file with
`unavailable: true` and `unavailableReason` (docs/106), and the page says it under the file, whose link
then opens the sandbox's file as it is now.

Why 2 GB: 80 files at the 25 MB a Tell may carry, and at docs/108's heavy rate of delivered files
(100 MiB a person a month) about twenty months of one person's; the measured store below is
three-thousandths of a percent of it, so no installation running today loses a copy to it. An
organisation sizes it with the volume (docs/108).

**Seeing it.** Settings → Sandboxes → "What the host process is using" (admin) shows used / limit and
says when it is past nine tenths (`GET /api/diagnostics/resources`, `keptFiles`). `agentbox doctor`
prints the same — the bytes, the copies, how many tasks and conversations, what tasks hold, what only
sent copies hold, what sharing saves — reads only, and exits 1 at nine tenths or past.

What the store held on the operator's own installation on 2026-12-05 (read-only, before format 3):
61,667 bytes in 7 files under 5 task keys (largest 12,899 bytes), no sent key yet, no digest under two
keys. A long-running remote installation was not reachable to measure.

A task assigned through the side door (`assign_task`) also keeps the agent's final reply to the
turn it ran (INV-1676, `src/host/task-reply.ts`): one history move by the agent, `reply: true`,
its note the reply as the transcript has it for that message, held values scrubbed, cut at 2000
characters. It is written before the turn closes the task, and `task_status` carries the latest
as `reply`. The whole reply stays in the agent's transcript; the task is not a copy of the
conversation, and a reply in a chat is still delivered to that chat as before.

### 2.7b `fork-events.jsonl` — what a person sees of the forks (INV-1667)

Beside `pending-work.jsonl` (`src/host/fork-events.ts`). The fork ledger is compacted to nothing
whenever nothing is open — it is for recovery, not history — so the forks a page shows are kept
here instead, one line per step and keyed by the ledger's id: `fork.spawned` (agent, parent
conversation, child conversation, the brief's first 120 characters, the task in hand),
`fork.started`, `fork.fenced` (the tool the fence refused), `fork.reported` (the handoff status),
`fork.merged` (the ledger's `committed`) and `fork.dropped`. Read once at start; rewritten as the
newest 500 forks, whole, past 4000 lines. Observation only: a failed write is a warning and the
fork runs regardless. Read by the thread picker (`forks` on each thread from
`GET /api/conversations`), the task card (`forks` on each task from `GET /api/tasks`), the side
door's `task_status` record and its `watch` feed, and the line a chat reply carries
("分了 N 个子任务，M 个完成").

### 2.8 `digest/<runKey>/package/`

One day, assembled from what is already kept (`src/host/day-package/`, INV-669). The
material half of the daily research digest: no prose, no vault, no network. `agentbox day
<YYYY-MM-DD> [--chat <chatKey>]`.

- `manifest.json` — the window as a local day with its UTC offset, every message (whole,
  as sent, with its attachments listed), every turn (model, build, how it ended), every
  source read (url, completeness, digest, which turn read it), every reply, and `gaps`.
- `sources/<sha8>.md` — the body of each kept source, redacted. A source the retention has
  already taken keeps its row with `state: expired` and loses only its body, which is what
  the self-describing pointer (§2.6) was for.
- `turns/<turnId>/reply.md` — what the agent finally said.
- `READY` — a generation timestamp on a comment line, then the sha256 of every other file.
  Written last, so its absence is how an unfinished package is told from a thin day.

Two properties do the work.

**Deterministic.** Every hashed file, the manifest included, is a pure function of the
day's material; the generation instant lives in `READY` rather than in the manifest so it
cannot poison that. Two runs over an unchanged day give identical hashes, which makes "did
anything about this day change" two numbers compared rather than a diff read. WACZ splits
its datapackage from its digest for the same reason.

**`gaps` is the honest part.** A day assembled from a host running an older build is
missing whole categories of material and looks exactly like a quiet day. Measured on this
installation on 2026-09-23: the host was 43 commits behind, so `results/` was empty and no
turn carried its evidence. So every degradation is named with its reason and the commit it
saw — `No turn recorded what it read … the host on this day ran a build before INV-665
(saw cc71f82)` — and a reader who sees an empty section can tell "nothing happened" from
"we could not know". Messages fall back from `messages.jsonl` to the transcript the same
way, and say so.


**Checking it: `agentbox digest validate <runKey>`.** Whether `draft.md` stands up
mechanically: citations resolve against the package, a sentence citing the agent's own turn
carries something else too, the short version is short, and **the digest is not the list it
was asked not to be**.

That last rule asks its question two ways, because the obvious way is easy to slip past.
**By citation, which needs no threshold**: a list has one section per message, section *k*
citing message *k* and nothing else. Exact, and rewording the headings does not touch it.
**By heading, approximately**: a section named after a message is named after it even when
the naming was paraphrased. Measured, reworded headings score 0.61 to 0.71 against the
messages they were named after, so the heading test alone is a threshold fight against
whoever is rewording and the citation test carries what it misses. A *run* of consecutive
sections rather than a count, because a day with one big thing in it legitimately gets one
section about one message. What a synthesis may not do is march.

No semantic judgement. That ceiling is 77% balanced accuracy on the public leaderboard,
with 0.4B and 405B models both inside 71.8 to 77.4, and a judgement wrong one time in four
cannot gate delivery (docs/71 §2). Semantics are for the gold days and a person's eye.
### 3.1 `work` volume — `/home/box/work`

The agents' output. Whatever they make, plus `recordings/*.mp4`. Owned by `box`.

**The only directory a person may browse from outside the box, and the only one that survives a
rebuild — deliberately the same set.** "You can download it" and "it will still be here tomorrow" are
then one rule rather than two.

`GET /api/files` lists it (with modification times, because "what did the agent just make" is the
question people have and alphabetical order answers a different one), `GET /api/file?path=…` serves a
file, and `POST /api/file` accepts one — the other direction, a person handing the agent a document.
All behind the UI's existing auth, and the upload requires the driving role: a viewer may read what
the agents made and may not add to it. `?download=1` switches `Content-Disposition` from `inline` to `attachment`, so a browser shows
what it can and saves what it cannot. Never cached: an agent rewrites its own output, and a stale copy
would be read as the current one.

Confinement is checked **twice, in two different ways**, because neither check alone is enough:

- The web server normalises the path and requires the `/home/box/work` prefix. This stops `..`, an
  absolute path elsewhere, and `/home/box/workfoo`. It cannot stop a symlink.
- The daemon resolves with `realpath` and requires the same prefix. This is what stops a symlink out
  of the tree — which an agent can create with one command.

Verified against a real box: `/etc/passwd`, the orchestrator's own token file, `..` traversal and a
sibling-prefix path are all refused by the first check; symlinks to both are refused by the second;
and an unauthenticated request gets 401. Reads are capped at 10MB because the body is base64 in JSON
— a third again on the wire — which covers reports, spreadsheets, logs and screenshots. Something
larger is a dataset, and the honest answer for a dataset is to archive it and say so.

### 3.1a `skills/` — `/home/box/work/skills/<slug>/SKILL.md`

Work an agent has done once and can do again. **A skill is a saved prompt the agent runs** — a
markdown file with `---` frontmatter (`name`, `description`, `scope`, `owner`) and optional scripts
beside it.

In the work volume rather than in orchestrator state, because that is the only location satisfying
all three things a skill has to be: writable by the agent with the tools it already has, readable and
editable by a person through the files view, and durable across a rebuild. The third argument settles
it alone — a skill with a helper script needs the script where `bash` can run it.

**The prompt carries an index, never the bodies**: names, descriptions and paths, and the agent reads
the one it picks. A dozen recipes in every request would cost more than the conversation, which is the
same reasoning that governs memory and compaction here.

**The index has a ceiling, and each description a window (INV-760).** `SKILL_INDEX_CHARS`
(13,500) is the most the index may take; past it a skill is named, not described — and a skill
that is only named is rarely opened (INV-715). The 41 skills a fresh box starts with took 12,816
of it on 2026-11-01, so the next two would have filled it. Rather than raise the ceiling (a
paragraph per skill, every turn, for every agent), `indexDescription` folds each description
to the sentences the index is read for: the opening one, the first that says *when* or names
triggers, the first that says what it is *not* for (including "use other-skill"), then the rest
in order while they fit `INDEX_DESCRIPTION_CHARS` (240), cut at a word with a mark. The 41 take
10,651; the SKILL.md keeps its full description for the agent that opens it. A test renders the
shipped skills plus five more and fails if any is left to a bare name. Measured against the
skill evals (`npm run scenario -- --skills --runs 3`, 24 starters × trigger + no-trigger, 3
runs each, MiniMax-M3.1-Flash, 2026-11-01): trigger 72/72 → 72/72, no-trigger 72/72 → 72/72;
mean system+tools 15,543 → 15,562 tokens, because the 24 starters are mostly under the window
already — the fold's 2,165 characters are saved on the hub packages, which the evals do not load.

Frontmatter is parsed with about ten lines rather than a YAML dependency. The failure mode of a real
parser is worse here: it rejects a file a person hand-edited slightly wrong, where this treats the
whole thing as a body and the skill still works under a name derived from its directory. A skill with
*no description* is the one case reported rather than ignored — the description is the only thing read
when choosing, so without one the skill exists and is never chosen.

**A skill can say what an agent may change in it** (INV-1375, `src/host/skill-contract.ts`, after
a learnable/fixed contract over the skill's files). A `skill.yaml` beside SKILL.md lists the `learnable` files (globs, with
optional `max_bytes`, `max_files` and required `frontmatter` keys), the `fixed` files, the
`fixed_frontmatter` keys whose value never changes (`allowed-tools` is the usual one) and
`max_diff_lines` per write (default 200). `write_file` and `edit_file` refuse a write to that skill
that breaks it — a fixed file, a file outside learnable, over a limit, a dropped or changed key, too
large a change at once, or a credential shape — so the file stays at its current version. skill.yaml
itself is never written by an agent, and one that does not parse refuses every write to its skill.
A multi-file draft (`checkSkillDraft`) has each offending file reverted to the current version
instead. A skill without skill.yaml is unaffected; writes through `bash` are not checked here
(skill provenance records them).

**Skills from elsewhere come in as drafts** (INV-1367, `src/host/skill-import.ts`):
`agentbox skills import <dir> [--agent <name>]` reads a folder with a SKILL.md, or a folder of
them — the SKILL.md layout other agent hosts and recording tools already write — and makes
each a teaching draft — the same review a demonstration gets; nothing is installed. Frontmatter is
reduced to name, description, `scope: global` and `allowed-tools` mapped onto our tools (inline,
bracketed or YAML-list form; Claude Code patterns like `Bash(gh *)` reduced to the tool, unknown
names dropped and shown to the reviewer); the body is kept as written; helper files (≤50, text,
no symlinks or dotfolders) ride along and are published before SKILL.md, under
`imported-<slug>-<id>/`. A skill naming the host's own records, or a SKILL.md holding a credential
shape, is refused; a helper holding one is left out and reported.

**A host-published skill has a history** (INV-1376, `src/host/skill-history.ts`): a git
repository at `~/.agentbox/skill-history` records every teaching or imported draft (author: the
agent) and every publish (author: the person), each publish tagged `skill/<dir>/vN`. A `CARD.md`
generated at publication goes into the box beside SKILL.md: version, who published it and when,
where it came from, and that nobody ran it — no evaluation is recorded per skill yet. The review
panel lists a published skill's versions; rolling back publishes an older one again as a new
version, so history is only appended. A credential shape refuses the commit. Skills an agent
writes directly in the box are not in this history; provenance records who wrote them.

**An evaluation can propose a revision** (INV-1377, `src/host/learning-material.ts`). `npm run
scenario -- --skills|--teach [--material <dir>]` and `scripts/preset-matrix.mjs --material <dir>`
write learning material: `tasks/<id>.json` (what was asked, what came back, tools, passed, the
feedback that says why, the skill under test) and `index.jsonl`, schema-checked and with
credential shapes redacted; never a fixture's expected answer or hidden rubric. `agentbox skills
improve <skill> --material <dir> [--from <SKILL.md>]` gives a teaching-style turn only that
material and the skill as it stands; its answer becomes a draft revising that skill (source
`eval`, the failing task ids as its basis) in the same review, published over the skill's own
directory by a person or not at all. For a starter skill the repo's copy stays canonical: a
published revision changes the box's copy, and the same text belongs in `starter-skills` too.

A `schedule:` line in the frontmatter makes a skill an **automation** — no second object and no
second store; the only difference between a recipe and an automation is a line of frontmatter. Five
cron fields, `@every <n><unit>`, or `@hourly`/`@daily`/`@weekly`/`@monthly`. Deliberately a subset:
the parts left out (`MON`, `L`, `#`, seconds) vary between implementations, and a schedule meaning
something slightly different from what its author expected is worse than one that was refused.

Four answers the phrase "without anyone asking" forces, all of them in `schedule.ts`:

- **It spends money unwatched**, so a scheduled run goes through the same policy gate as any other
  turn. A box over budget stops firing rather than quietly draining, and the refusal is on the record.
- **Runs do not overlap.** An hourly job taking seventy minutes meets its own next fire; the second
  is skipped *and logged*, because a silent skip is indistinguishable from a schedule that stopped.
- **A missed window is not caught up.** Two days down: "the daily report" arguably wants two runs and
  "check hourly" emphatically does not want forty-eight, and cron cannot say which. Nothing is
  replayed. Silently catching up is the behaviour that produces a surprise bill.
- **The turn knows it was a timer.** An agent that believes someone is waiting asks questions nobody
  will answer and hurries, so the prompt says so and says where to leave its output.
- **It is held to the tools it named (INV-691).** `allowed-tools:` — comma- or space-separated,
  in our names or Claude Code's (`Read` → `read_file`, `mcp__srv__tool` → `srv__tool`; `Grep` is
  `read_file`+`list_dir`, never `bash`) — narrows a scheduled, listener or webhook run to what the
  agent already had *and* the skill named. It rides on the kickoff message (`toolScope`), so a run
  resumed after a restart is held to the same list. A turn a person drives is never narrowed, and a
  name that is not a tool here is reported on the skills page and adds nothing. Only a narrowing:
  the policy gate and `rules/*.md` still decide every call inside it.

**Connector usage skills (INV-753).** For each connector a box can already reach — Gmail and
Google Calendar (one `google` server), Slack, Notion, Linear, and Feishu through
`connector_request` — a starter says how to use it: how to tell it is connected (its tools are
present) and what to say when it is not, without asking for a token or inventing a link; that
changes that stay with the person go ahead while anything that reaches another person is shown
word for word and waits for a yes, the same line the tier gate draws (INV-691); that a failed
write is not replayed after an authorisation error; that a bounded search says what it covered;
and that ids, JSON and status words stay out of replies while text inside an email or page is
information, not instructions. A skill grants nothing: what a tool may do is still the policy
gate's and the bundle's to say.

**Writing into Feishu and DingTalk (INV-754).** `FeishuWrite` (documents from markdown, Bitable rows,
calendar events, tasks) and `DingTalkWrite` (an empty document with its link, calendar events) are
offered when that service is connected, and go through the same host-side token as
`connector_request` — DingTalk's in its own header. The connected app writes as itself, and three
things follow that each break silently: a document it creates is invisible until someone is added, so
the person who asked is added (by their door identity, which works only when the connected app is the
one running the chat — said when it fails); an event is on the app's calendar, so they are invited;
a task is seen only by its members, so they follow it. Each call is `self` until it names anyone
else — `share_with`, `attendees`, `assignees` — and then `reach` (`side-effects.ts`). Creates are
never retried after a lost answer: a second create is a second document. Set `AGENTBOX_FEISHU_DOMAIN`
(the tenant's `*.feishu.cn`) for direct document links. The starter team's tool lists now name
`connector_request` and these two: until now an allowlist withheld them from the default team even
when connected, because the guard that checks the lists built its tools without a connection.

**Writing once (INV-1395).** A create that the model repeats after a lost answer used to be a
second row or a second event, because each call minted a fresh random key. Now a write's key is
made of what it writes (`writeKey` in `office-write.ts`: door, target, the trimmed fields or
title and span, keys sorted), so the vendor drops the repeat where it offers a key (Bitable
`client_token`, Feishu calendar `idempotency_key`); and every create looks first — a row with the
same first-field value, an event with the same title starting at the same second, an open task of
the same title, a DingTalk event of the same title in the same span — and answers `duplicate_of
<id>` with the existing object's link instead of creating. After a create, the object is read
back: the create's answer is the vendor accepting the request, the read is the object being
there. A read-back that fails is `unknown` with "search for it before writing again", not a
failure and not a success. The tools' bodies live in `office-write-tools.ts`.

**Writing a skill, and two hints (INV-755).** The `skill-authoring` starter is how a skill should
be written here: a description that starts "Use when…" in the words people say and names the
neighbour it is not; a short body in one of two shapes (tool: purpose, tools, authorisation,
rules — or workflow: purpose, steps, output contract, rules) with references beside it read on
demand; and, for a routine, a body that stands alone, because a run gets none of the conversation
it was written in. A process that has to stay up across a reboot or an image upgrade is
`on_boot` and `daemon` in that same skill; the skills index names that part on every turn. `authoringHints` checks the two parts a machine can: a description with no
when-wording, and an unattended skill whose body points at "as above" or "刚才". They appear as
notes on the skills page for skills an agent wrote (`authored_by`), and beside a teaching draft for
its reviewer — computed on read, so a draft's digest never moves. Advice only: neither ever stops a
skill loading or a draft being published.

**Goals and forgetting (INV-757).** A goal is a task with `goal: { area, commitment }` — the board
is its one home: `due` is the next check-in and the aging sweep is the follow-up. `Tasks` create with
`goal_area` refuses a second open goal in the same area and names the existing one, which is what
stops a second intake; the `goals` starter says to look first, set up once, and then only follow up.
The sweep never archives a goal (INV-768): past the second check-in it asks again every
`GOAL_QUIET_FACTOR` gaps rather than going quiet or closing, and a close proposal on a goal expires
when its window passes instead of closing it — a goal ends on the person's word only.

**A goal the agent pursues (INV-769, docs/74).** `/goal <objective>` in a private chat puts a
`pursuit` on a task: the person's words verbatim, a checklist that only grows, limits and spend,
and a `workId` every later turn of it shares. It is a host control command beside `/new` — never
sent to the model, refused in clean and recovery contexts, on the team room, in groups, and on
the web door in this version. The board derives the task's status from the pursuit (`active`/
`verifying` → doing, `paused` → blocked, `complete` → review, `cleared` → dropped) and refuses to
move it on anyone's word but the gate's or the requester's: the assignee's `done`, `turnFinished`,
the ageing sweep and a silent close proposal all leave it where it is. The first turn after
`/goal` is a host-authored brief that drafts the checklist through the `Goal` tool and shows it to
the person; a checklist command runs nowhere until `/goal confirm n`. A running pursuit refuses
`/new` and says how to let go (`/goal pause`, `/goal clear`); a paused one does not. The prompt
carries the goal every turn, rendered from the board, so compaction cannot lose it.

**The continuation loop (INV-770, `src/host/goal-loop.ts`).** While a pursuit is `active`, the host
keeps it moving: each time its conversation goes quiet — no running or open turn, nothing queued,
no question or approval waiting on the person — the loop arms one continuation, 1.5 s later, and
starts it only if the conversation is still quiet then; a person's message arriving first makes it
stale, and a stale wake that reaches the front of the queue is not run. The wake is a host
notification (`<host_notification source="goal">`: the objective as data, the checklist, the last
verdict, the pursuit rules), sent `synthetic` on the `background` lane through the wake gate, and
its turn runs under the pursuit's `workId`, writes its inbound entry as the host's, runs no inner
continuation, and files its closing words as blocks that `replySince` never delivers. A person who
steers into it is answered as a person. Four stops: three continuations in a row that called no
working tool (`GOAL_BOOKKEEPING_TOOLS` do not count) pause it as `anti_spin`; plan + todos +
workspace manifest unchanged across two continuations pause it as `stalled`; at the continuation
count or active-time limit the last wake is finish-only (one round, `tool_choice: none`) and its
report is the one continuation text the person is sent. A continuation turn that fails is retried
twice with 30 s × 2ⁿ backoff, then pauses the goal as `error`. The person is told only when the goal
stops, in the chat it was set in (`pursuit.chatKey`). Counters live on the board, so a restart
re-arms every active goal (`rearmGoals`) under the same id. The bus now emits `turn_finished`
after the conversation is free, not before.

**The completion gate (INV-771, `src/host/goal-gate.ts`).** An executor claims completion with
`Goal claim_complete`, one evidence pointer per checklist item; it cannot finish a goal itself. The
host's own checks come first and cost no model: an open todo refuses the claim outright, and an
artifact path missing from the workspace manifest taken at that moment rejects it. An accepted
claim puts the pursuit in `verifying` — on the board, with the verifier's conversation
(`goalverify-<task>-<claim>`), the attempt, and the manifest's digest — and wakes the same agent
in that conversation, which has no history of the work, with `VERIFIER_TOOLS` (read_file,
list_dir, bash, ReadKept) where bash runs only the commands the person confirmed with
`/goal confirm n`, exactly as written, and refuses anything else. The brief carries the objective as
data, the checklist and the executor's pointers, never the executor's account, and asks for headers
plus one line per item; the host parses the verdict (`parseGoalVerdict`). It fails closed: a turn
that fails or ends without a parsable verdict is run once more and then handed to the person; a
workspace whose digest changed during verification voids the verdict; a late report from an
earlier attempt is ignored. A pass moves the pursuit to `complete` and the task to `review`, where
only the requester's word is done. A rejection writes the verdict and next action onto the
pursuit, marks each checklist item, returns the goal to `active` for the loop to carry the next
action — and the third rejection in a row pauses it as `needs_person`. On startup a goal left
verifying finds its verdict in the verifier conversation's transcript or is rejected as
interrupted. The person hears the verdict either way, in the chat the goal was set in.

**A goal's budget (INV-772).** `/goal <objective> --budget 200k` (or `/goal budget 200k` on the
goal that is running) caps one goal's spend; without one the spend is only recorded. The unit is
input-token equivalents: every turn of the goal — continuations, the finish-only report, the
verifier's turns — sums its rounds' usage and weights each class by the provider's
`tokenWeights` (MiniMax-M3: input 1, cache read 0.1, cache write 1, output 4; the defaults are
1 / 0.1 / 1.25 / 4), and the turn's report carries the number onto `pursuit.spent.cost`. That
is where the bill lives: not recomputed from usage rows, which keep 48 hours and carry no
prices, and not the machine-wide ceiling docs/16 chose to observe first. Past 80% the
continuation notice tells the executor how much is left; at the limit the next wake is
finish-only and the goal pauses as `budget`, with the report delivered. `/goal` shows spent and
budget.

Forgetting is `Forget` (`src/host/forget.ts`), in two turns. **plan** searches every place the words
can be — both memory tiers and the box's mirror of them, kept pages, kept results, the board with its
history, the commitments ledger, and routines — and answers in counts and names, never the words;
the plan is held in memory only, because a stored plan is a stored copy. **confirm** is refused in
the turn that made the plan and until the person has spoken since. It searches again from scratch,
pauses routines whose text holds the words before anything else (a producer left running writes it
back), then drops memory lines (the one place memory is deleted rather than retracted — a retraction
has to carry the text to match it), re-renders the mirror, deletes kept files, scrubs the board and
rewrites it as one snapshot per task so earlier wording goes too, scrubs the ledger — and searches a
third time: "forgotten" is said only where that last search came back clean. Kept, and said so in
counts: transcripts, the message log and audit lines (withdrawing never deletes the record of what
was said), and skills that merely mention the words, which are the person's to edit.

**Seeding, and the three answers (INV-688).** `.seeded` records `<slug> <sha8>` per line:
what has been offered and which version. Three states stay distinct where there used to be
two.

| in the box | what happens |
|---|---|
| never offered | seeded |
| offered, and the file is still the one we wrote | replaced, if we have a newer one |
| offered, and the file has been edited | left alone, **and named every run** |
| offered, then deleted | stays deleted, however new our version is |

The previous marker recorded *that* a skill had been offered and not *which version*, so
"already there" and "already correct" were one answer. `daily-research-digest` shipped on
2026-09-24 pointing at a host path its reader cannot see; the fix reached new boxes and
could never reach the box that already had the broken copy, and nothing said so.

A bare slug, which is every line a pre-INV-688 marker wrote, means offered with the version
unknown, and the conservative reading of that is "not ours to replace". That alone would
have left the first box this was built for still holding an unrunnable skill, so a starter
may also name **its own past versions** (`supersedes`). Matching one is proof the file is
ours and untouched whatever the marker forgot. An allow-list of exact digests and not a
heuristic: we claim authority only over bytes we can name, and a version nobody listed
stays the owner's. A file we could not read is never overwritten either.

Skill-hub packages keep the offer-once rule. We copy them as-is and do not author them, so
"we fixed it" does not arise the same way, and a package is several files where a starter
is one.

Read at most every few seconds, and the load reports whether the directory was actually **read** as
distinct from being read and empty. Those mean opposite things: without the distinction a box
restarting replaces a good list with an empty one, and since the list is in the prompt, that reads as
"you have no skills" rather than "we could not check".

### 3.1a′ `.lumenbox/org-skills/` — the organisation's skills, as a box holds them (INV-2222)

`/home/box/work/.lumenbox/org-skills/<slug>/` (`orgSkillsDir(box)`; under a host box's own work
directory), and `.placed.json` beside the skills: slug → the digest the server last placed, so
a host that restarted can tell an update from a change made inside the box. Owned by the box's
user, every file and directory without write bits. Nothing reads it as a source: the server
writes it over from §2.2h at every sync, and the directory is removed with the last skill.
An organisation with no skills, and a personal installation, have no such directory.

### 3.1b `chats/<conversation>/outbox/` — checked before it goes (INV-692)

A turn that belongs to an outside chat hands a person files by writing them to
`/home/box/work/chats/<conversation>/outbox/` (`chatFilesRoot`, `prompt.ts`). When the turn
ends they are pushed into the chat and moved to `sent/`; a push that fails leaves the file
where it was.

Before that, the bytes are checked (`checkDeliverable`, `src/host/deliverables.ts`), because
"the script ran" and "the file opens" are different claims and the second was never checked:

- **broken** — cannot be opened as its extension says: a `.docx` that is markdown, a zip cut
  off before its directory, an Office package without `[Content_Types].xml` or its main part,
  a PDF without `%PDF-` or `%%EOF`, an image whose bytes are another format, JSON that does
  not parse, an empty file.
- **suspect** — opens, but reads unfinished: `{{placeholder}}`, lorem ipsum, `[插入…]` /
  `[insert …]` / `[TODO]` slots, a CSV row whose width disagrees with the header (quoted
  separators understood). A bare "TODO" is not flagged: a task list is a real deliverable.

Unknown extensions and files over 25MB pass unchecked; a check we cannot make is not a reason
to hold somebody's file.

The check runs in two places. **In the turn**, when the model gives its final answer, the
outbox is read and any finding goes back to the model once, like the quote gate — at most
twice per turn, silent when every file is fine. **At delivery**, `deliverFiles` holds back
whatever is broken: it is not pushed, stays in the outbox, the task does not close as done,
and the chat is told which file and why. Suspect findings never block delivery; the agent was
asked about them and may have said the slot is intended.

### 3.2 `config` volume — `/home/box/.config`

What the box logged into and how the desktop looks: browser profiles per display
(`box-chrome-<n>`), dconf, libfm, pcmanfm, plank, Thunar.

**Re-seeded from the image on every start.** A volume outlives the image it came from, so
without re-seeding a box created months ago keeps its old desktop config and a fix shipped in
the image never arrives. Only the files the image owns are overwritten; browser profiles are
left alone, since they are why the volume exists.

### 3.3 Ephemeral, in the container layer

`/tmp/xvfb-N.log`, `xfwm4-N.log`, `picom-N.log`, `plank-N.log`, `pcmanfm-N.log`,
`x11vnc-N.log`, `novnc-N.log`, `autocutsel-N.log` — rotated by copy-then-truncate past 2MB.
`/tmp/agentbox-crashes.jsonl` — crash records from PID 1. Session state for shell sessions.

Deliberately ephemeral: a fresh container should have fresh logs, and none of this is evidence
anyone needs after the box is gone.

## 4. In-memory only

Named because losing them is a design decision, not an oversight.

| State | Lost when | Consequence |
| --- | --- | --- |
| Desktop→owner bindings | boxd restarts | Rebound on the next ensure |
| Component restart history | boxd restarts | An abandoned component is retried |
| Crash aggregation counters | PID 1 restarts | Pending counts unflushed |
| In-flight turns | Orchestrator restarts | The turn is lost; its transcript keeps what completed |
| Recording state | boxd restarts | The file is playable up to near where it stopped |

The last row is the one that took work: a killed recorder used to leave an unplayable stub.

## 5. Identifiers

| Identifier | Form | Scope |
| --- | --- | --- |
| Agent id | UUID v4 | Directory name, stable for life |
| Display index | 1–32 | The box; one agent each |
| Box token | 32 hex | One box; the API bearer |
| UI token | 32 hex | One UI; whoever holds it drives everything |
| Owner token | 32 hex | One agent's desktop claim |
| Recording file | `<agent>-<ISO timestamp>.mp4` | Sanitised: no path separators survive |

## 6. Why the filesystem

- An agent can read a teammate's profile with the same shell it uses for everything else. No
  API, no schema migration, no second source of truth.
- A person can read and repair everything with an editor.
- Append-only transcripts cannot be corrupted by a concurrent writer, and a truncated last
  line costs one entry.
- No process to run, back up, or upgrade separately.

## 7. What it costs

Honestly, since these are the findings a review should raise:

- **Retrieval is lexical, and now has one exception.** Word overlap over short facts is the easy
  case, and a vector store would still be infrastructure bought for an unmeasured problem — that
  trigger stands: roughly 500 records where word overlap demonstrably misses something, with a
  specific example rather than an impression.

  Personal and shared memory are screened for relevance even when everything fits. Empty selection
  means no memories, and a subset never refills spare space with rejected records. With no query,
  none are injected. Selector failure/unavailability falls back only to lexically related `fact`
  records after resolving retractions, not automatic notes or episodes and not a scored default.
  This is conservative: lexical recall can miss relevant facts and `fact` is not proof of truth.
  Non-empty memory now costs a selection call per tier per turn when a selector is configured;
  projections remain fixed through continuations. No vector store or provider change is implied.

  The turn ledger's optional `memoryProjection` records separate personal/shared selection methods,
  SHA-256 record identifiers for body/index candidates, and relevance exclusion counts. It stores
  no additional memory text; hashes are diagnostic identifiers, not secret anonymisation. Old ledger
  records without this field remain readable. This manifests memory projection only, not every
  possible context source. Explicit Recall/history/mirror access remains available in normal turns;
  this relevance filter is not a clean-session isolation boundary.
- **Unbounded growth on disk, for the transcript only.** Requests are bounded by compaction
  (§2.2.1) and the transcript file still grows forever — deliberately, because the record is the
  product's provenance claim. Memory no longer shares that property: `memory.jsonl` was the one
  durable log that never compacted its own file (usage, policy, claims, the inbox and the turn
  ledger all rewrite their tail), which was an inconsistency rather than a decision — the *view*
  was always bounded, so nothing above the file noticed. Past a line threshold it is rewritten down
  to the live view dedupe already computes, original bytes and timestamps kept, so the view and the
  decay are untouched. The cost accepted matches every other log: "what was believed when" is only
  recoverable back to the last compaction. Shared shards compact together, never one at a time — a
  retraction in one agent's shard withdraws a fact in another's, and the rule that keeps every
  crash point safe is that a record-key retraction is only dropped once nothing it could kill remains
  on disk. Source tombstones are never dropped: they are the admission guard that prevents a delayed
  extractor, template migration or shared-memory write from recreating already withdrawn material.
- **No query.** "Which agent touched this file", "what happened on Tuesday" mean reading every
  file. Fine for one box, not for a fleet.
- **No transactions.** Atomic profile writes and append-only transcripts cover the realistic
  cases; a crash between appending a `blocks` entry and its `results` entry leaves an orphan,
  which replay tolerates but which is real.
- **One format number for the home, none per record.** `FORMAT` (§2.0) says which layout the
  whole directory is in, and a change to it is a numbered migration with a fixture behind it. An
  individual transcript entry or profile still does not say which version wrote it: a change to
  one record's shape that is not made a migration has to be backward-compatible by inspection, and
  the upgrade fixture is what notices when it is not. Box volumes carry no number of their own.
- **Backup is off unless asked for.** `agentbox backup` copies the home now, and
  `AGENTBOX_BACKUP_HOURS` takes one on a timer, keeping the last seven (`src/host/backup.ts`); with
  neither, nothing copies it.
- **Concurrent orchestrators are undefined.** Two writing one agent's transcript interleave
  entries. Nothing prevents it and nothing detects it.

## 8. The mirror in the box (2026-09-02)

`memory.jsonl` stays the record of truth on the host. Since 2026-09-02 every change to it, and
every box connect, also writes a read-only projection into the box at
`/home/box/work/memory/<agent-id>/profile.md` (facts and pitfalls, live view, retractions
applied, newest first) and `log/YYYY-MM.md` (notes and episodes by month). The header of every
file says it is a mirror; `RememberFact` is the only way memory changes.

Keyed by the agent's id, not a slug of its name (INV-867, 2026-09-29). The slug is lossy — every
name with no ASCII letters or digits becomes `agent` — so agents named 张三 and 李四 wrote one
directory, overwrote each other and could read each other's memory; the standing files had been
fixed the same way (INV-803). On the first sync after a box (re)appears the host removes the old
`/home/box/work/memory/<slug>/` directory for each agent's name (never one named like an agent id);
nothing is lost, because the id-keyed mirror is rewritten in full from the host record. A write the box refuses
is a `[memory-mirror]` log line and nothing else — the host record is unaffected, and the file
is rewritten on the next change or connect. Unchanged files are not rewritten.

### `trace-spool/` — trace batches waiting to be resent (INV-3584)

When `AGENTBOX_TRACE_URL` is set and the collector does not accept a batch (a network error,
timeout, 5xx, 408 or 429), the batch is written to `trace-spool/` and sent again with backoff,
including after a restart and while no new spans arrive. A permanent 4xx drops the batch and
counts it. The queue holds at most 256 files or 16 MiB; past that the oldest batches are dropped.

Each file is `{ target, body }`: `target` is an irreversible SHA-256 digest of the collector URL
and the auth identity (`AGENTBOX_TRACE_AUTH`) the batch was meant for, and `body` is the OTLP JSON
body. Neither the credentials nor the collector URL, which may itself carry credentials, is stored. The body can contain conversation text (`gen_ai.content`) when span content capture
(`AGENTBOX_TRACE_MESSAGES`) is enabled. The directory is mode 0700 and files are mode 0600.
A batch is removed after the collector accepts it, so a crash between that response and the
removal can send the same batch once more (at-least-once). A batch whose digest does not match the
current collector URL and auth identity, or that is in an older format, is dropped and counted when
the queue is drained, and is never sent to the new destination. Drops are logged by reason: queue
bound, permanent rejection by the collector, or destination mismatch. When `AGENTBOX_TRACE_URL` is unset,
no tracer runs, nothing is written, and nothing is sent.
