<!-- doc: 93-skills
     title: Skills: the SKILL.md contract, where skills live, and how a skill becomes a routine
     family: spec
     status: current
     domain: skills
     updated: 2026-12-29
-->
# Skills: the SKILL.md contract, where skills live, and how a skill becomes a routine

> [Box authority](130-box-authority.md) takes precedence for permissions inside and
> across Boxes. Verify implementation separately for the version in use.

This is the one home of what a skill is. The parser is `src/host/skills.ts`; the scheduler,
listener and webhook runner are `src/host/schedule.ts`; the starters are
`src/host/starter-skills.ts`. Where this page and the code disagree, the code is right and
this page is the bug. The field table in §2 is checked against the parser by
`src/host/architecture-guard.test.ts`.

## 1. What a skill is

**A skill is a saved prompt the agent runs**: a markdown file saying how to do something,
optionally with scripts and assets beside it. It is not a plugin, a DSL or a workflow graph.

- **Where it lives.** `/home/box/work/skills/<slug>/SKILL.md`, in the box's work volume
  (`SKILLS_DIR`). That is the one place that is writable by the agent with the tools it already
  has (`write_file`, `bash`), readable and editable by a person through the files view, and
  durable across a rebuild. A helper script has to be where `bash` can run it, which rules out
  anywhere outside the box. On a host box (the person's own machine) the work volume is the
  box's work directory, so the skills are at `<work>/skills/<slug>/SKILL.md`: every host-side
  reader and writer (seeding, the index, templates, the skill-file checks) asks
  `skillsDir(box)` in `src/host/box-paths.ts`, never the literal path (INV-1719).
- **The slug is the directory name**, and the skill's id. A directory without a readable
  `SKILL.md` is a directory, not a broken skill. Every other *file* in the directory is a
  helper, named in the index so the agent knows it is there to be run.
- **Further roots.** `skillRoots` in config names more directories inside the box, searched
  after `SKILLS_DIR` in order. A slug found in an earlier root wins, and the shadowed one is
  reported as a problem rather than resolved silently.
- **The organisation's skills** are a second root on an organisation's boxes, with no setting:
  §1a.
- **Bodies are not in the prompt.** Each agent's prompt carries an index: name, a folded
  description, the path and the helpers, plus when the skill runs by itself. The agent reads
  the body it wants with `read_file`. There is no `UseSkill` tool, deliberately.
  Limits: a description longer than 400 characters (`MAX_DESCRIPTION_CHARS`) is cut, with a
  note; the index line keeps at most 240 (`INDEX_DESCRIPTION_CHARS`, the "when" and "not
  for" sentences first); the whole index takes at most 13,500 (`SKILL_INDEX_CHARS`), and past
  that the rest are named by slug only. docs/05 §3.1a has the measurements behind the numbers.
- **Who sees it.** `scope: global` reaches every agent in the box; `scope: agent` reaches only
  its `owner`.
- **What is refused at load.** A skill that names the host's own records
  (`control-surfaces.ts`) is not loaded, whoever wrote it. A skill whose body is empty, or with
  no description, or with a frontmatter value that cannot be read (table below) is not loaded
  either. Every refusal and every note is returned as `problems` by `GET /api/skills` — said,
  never swallowed.

## 1a. The organisation's skills (INV-2222, docs/109 §6)

A skill lives in one box, so a tool every member needs was one import per box. On an
organisation installation an Admin publishes a skill once, to the server, and the server places
it in every box. A personal installation has none of this: no library, no directory, no second root.

- **The library is on the server**: `<home>/org-skills/<slug>/v<n>/` and the ledger
  `org-skills.jsonl` (docs/05 §2.2h, `src/host/org-skills.ts`). Published from a folder the Admin
  uploads, a skill of a template document, or a skill in a box the Admin may enter; publishing a
  name again is an update, a new version; withdrawing removes it from every box.
- **What is refused at publish**: everything a box's own skill is refused for at load, and
  four things because every box will carry it — a description over 400 characters (a box's own
  is merely cut), anything credential-shaped in any file or a value the vault holds (docs/15),
  `scope: agent`, and a `schedule:` or `trigger:`: a routine is switched on by its person (docs/29),
  not started in every box by a publish.
- **In a box** it is at `<work>/.lumenbox/org-skills/<slug>/` (`orgSkillsDir(box)`), beside the
  box's own skills directory and not in it. It is a projection: the server writes it and reads it
  only to compare. A box is synced when it connects, when the library changes, and on a sweep
  every thirty seconds for whatever those missed; a box that is down is synced when it comes back
  (`src/host/org-skill-sync.ts`).
- **Read-only means this.** The box's daemon runs as the box's user, who is also the agent's
  shell and has `sudo` in the image, so nothing the host writes there is beyond that user's
  reach. Three things hold instead: every file and directory is left without write bits, so a
  write is refused until somebody `chmod`s it on purpose; an agent's `write_file` and `edit_file`
  to that directory are refused by the host; and whatever was changed anyway is written over at
  the next sync and shown to the Admins as drift, path by path.
- **A name both have — the one rule:** *a skill the organisation marked required is read and the
  box's own of that name is not; any other organisation skill gives way to the box's own.* Either
  way the index line of the one that is read says which it is and that the other is not used,
  and the skills page lists the shadowed one as a problem.
- **The index.** Organisation skills are in the same index, within the same 13,500 characters.
  When it does not all fit, required organisation skills are described first, then the box's
  own and the shipped ones, then the other organisation skills — which are therefore the first
  to become a bare name. The shipped descriptions are the ones the skill evals measured and a
  box's own are what its agents wrote for their work; a publish to everybody does not push one
  of those out, and "required" is the Admin saying this one is worth it. Measured 2026-11-28 on
  a fresh box: 42 shipped skills take 10,974 of the 13,500; ten organisation skills with
  descriptions averaging 132 characters add 2,364 bytes to the prompt and all 52 are still
  described (13,144 used); at fourteen, three of the organisation's that are not required are
  named only and all 42 shipped keep their description. With no organisation skill the index is
  byte for byte what it was (the prompt ratchet's ceilings did not move).
- **A member offers a skill of their own** from a box they may enter (`POST /api/org-skills/offer`,
  a driver or an Admin). It waits, held: placed in no box and read by no agent. The Admins see its
  files, what the publish checks say of them now and the warnings of §2a, and approve — published as
  that Admin's own act, exactly as offered — or decline with a reason the member is given. What a
  publish refuses is refused at the offer, so a credential never waits on the server's disk.
- **The sweep, at size.** Every minute each connected box is looked at: a box that was current is
  asked for one file, `.placed.json`, and compared with the library — one request, nothing hashed in
  the box. A box that was not current, that just connected, or every box after the library changed,
  is read back whole, which is where drift is found. Eight boxes at a time, a minute each at most: a
  slow or dead box is marked behind with the reason and holds up nobody. Measured 2026-11-28 at 300
  boxes over loopback HTTP through the real box client: an unchanged sweep is 300 requests, ~55 ms,
  17 KB sent and 334 KB received; a full check of every box with ten skills is 19,200 requests in
  ~3.9 s.

## 2. The SKILL.md contract

```
---
name: Weekly report
description: Use when someone asks for the weekly numbers; reads the sheet and writes a summary.
schedule: "0 9 * * 1"
timezone: Asia/Shanghai
agent: Ada
deliver: feishu:oc_…
mode: observe
authored_by: Ada
because: they asked for this three Mondays running
---
1. Open ~/work/data/weekly.csv …
```

**The frontmatter is not YAML.** It is `key: value` lines between two `---` lines. Keys are
case-insensitive; a key not in the table is ignored, not rejected (hub packages carry
`license`, `homepage` and others). A value in quotes is exactly its quoted span; an unquoted
value loses an inline ` # comment`. A value of `|`, `|-`, `>` or `>-` folds the indented lines
that follow into one line, as hub packages write `description`. A file without frontmatter is
all body, and the skill is named after its directory — but without a description it is
refused, because the description is the only thing read when choosing a skill.

| key | meaning | absent | refused when |
|---|---|---|---|
| `name` | Shown in the index and the automations list. | The slug, hyphens as spaces. | — |
| `description` | When the skill applies, in a sentence or two. Start with "Use when…". | **Required.** | Missing or empty. Over 400 characters is cut with a note, not refused. |
| `scope` | `global` or `agent`. | `global`. Any value but `agent` is `global`. | — |
| `owner` | With `scope: agent`, the agent it belongs to. | Ignored without `scope: agent`. | — |
| `schedule` | Five cron fields (`*`, numbers, lists, ranges, `*/n`), `@every 30m` (minute floor), `@at <ISO instant>` (once), or `@hourly` `@daily` `@midnight` `@weekly` `@monthly`. | No timer. | Not one of those forms (`schedule-time.ts`). |
| `timezone` | IANA zone the schedule's times are read in (`America/New_York`, not `ET`). | The host's clock. | Unknown zone, or set without a `schedule`. |
| `agent` | A request for which agent a run wakes. Honoured where the host knows who is asking (see "Who a routine runs as"); not read again at run time. | The sandbox's default agent. | — |
| `deliver` | The chat a run reports to, as a chatKey (`feishu:oc_…`). | No chat hears the run. | Set without a `schedule` or `trigger: webhook`. |
| `deliver_when` | `always`: every run is delivered. `changed`: a result identical to the last, or a run with nothing to say, stays on the results ledger. | `changed`. | Any other word. |
| `trigger` | `message` (a listener) or `webhook` (a URL, docs/44). | Not triggered. | Any other word. |
| `match` | With `trigger: message`, a `/regex/flags` or a phrase matched case-insensitively. Fires once per matching message from a person and replies where it was said. | — | Missing with `trigger: message`; set without it; set with `trigger: webhook`; an invalid regex. |
| `chat` | With `trigger: message`, the one chatKey (or its threads) to listen in. | Every chat. | — (ignored without a listener). |
| `paused` | `true`: off until a person turns it on. | Not paused. Only the exact word `true` pauses. | — |
| `overlap` | Recurring schedules only. `coalesce` retains one follow-up when scheduled windows find an active run. It checks the same agent, schedule and destination, and uses the ordinary pause, check and permission gates on the next available tick. The skill decides coverage from its own cursor. `skip` samples only at future due times. Neither replays pre-upgrade skips or downtime. | `coalesce` | Other values, one-shot or non-scheduled skills. |
| `when_idle` | `run`: the routine keeps its schedule when nobody has written to the box for days (a weekly report). `pause`: it stops with the rest and resumes when a person writes (docs/04 §14, INV-741). | `pause`; on an organisation server `run`, and only a written `pause` holds it (INV-3001). | Any other word. |
| `urgency` | `urgent`: what fires the routine, what it reports and that it stopped running take attention — background work makes way, the person is told at once past the quiet window and the daily allowance, and it leads "Needs you" (docs/118, INV-2643). Only a person sets it: an agent's write that adds the line loses it. | `normal`. | Any word but `normal` or `urgent`. |
| `mode` | `off`, `observe` or `auto`: how a routine may act (§4). | `auto`. | Any other word — "observe" misspelt must not mean "run". |
| `until` | The last day a scheduled routine runs (`2026-12-16`, read in its `timezone`), or an instant (`2026-12-16T18:00+08:00`). After it the routine is ended (§4). | It never ends by date. | Not a day or an instant; set without a `schedule`. |
| `max_runs` | How many timed runs a scheduled routine has before it is ended (§4). | It never ends by count. | Not a whole number from 1; set without a `schedule`. |
| `for` | The id of the task a scheduled routine serves (`t12`); the routine is ended when that task is done or dropped (§4). | It serves no task. | More than one id; set without a `schedule`. |
| `check` | A script in the skill's own folder (`check.sh`, `scripts/check.sh`) the host runs in the box before each timed window; when it says nothing changed, no turn starts (§4). | Every window runs. | A path outside the skill's folder, or one that would need quoting; set without a `schedule`. |
| `service-review` | Review a service at least once per N checked windows, including quiet windows (§4). | Ordinary check behavior. | Missing `check`, or N is not a positive safe integer. |
| `handling` | `read-only` defaults to file reads, directory listings, silence and run reports. Explicitly list other observation tools such as WebSearch and ReadHistory to use them within the agent’s permissions. Mixed tools such as Jobs, arbitrary shell, delegation and unknown operations are excluded. The skill note lists removed entries. Run reporting and checkpoints stay available. The host can still execute the installed check. | `act` keeps the declared scope. | Any other value. |
| `process` | Group routines with this business process name in the same sandbox. The run history records the parsed instructions’ revision and a reference to the input message. | — | — |
| `process_owners` | Comma-separated names displayed together for the process. These names grant no access. | — | — |
| `process_role` | The runner’s role in the process, such as collection or triage. Use `agent` to assign the runner. | — | — |
| `authored_by` | Who wrote it, when an agent did. Provenance, not a permission; turns on the authoring hints. | — | — |
| `because` | Why it exists, in the author's words. Shown wherever the routine is listed. | — | — |
| `allowed-tools` | The tools the skill needs, comma- or space-separated, optionally in `[…]`. Claude Code names map through `engine-tools.ts`; `mcp__server__tool` is our `server__tool`. When the skill runs unattended, the turn is offered only tools the agent already had **and** the skill named — a narrowing, never a grant. A turn a person drives is not narrowed. | No narrowing. | — (an unknown name is reported in a note and contributes nothing). |
| `connectors` | The connectors the skill's work needs, comma- or space-separated: an OAuth connection (`github`, kept in the vault as `oauth:github`) or an MCP door / configured server (`mcp:notion`). Read before a run, a task or a template's setup starts (`credential-coverage.ts`, INV-1666): a routine missing one is skipped and paused with `missing_credentials`, a task waits with a "before this can start" card. A statement, never a grant. | Nothing is checked. | — |
| `secrets` | The vault secret ids its host commands name (`RunOnHost`'s `secrets`), same list form. Checked the same way: the secret must exist and a live grant (or the box's bundle) must cover the agent. | Nothing is checked. | — |
| `outbound` | Structured outbound actions this routine asks to perform, comma- or semicolon-separated `<action>:<channel>:<target>` entries (`send_message`, `send_alert`, `post_update`, `deliver_report`). A declaration, never a grant: actual sending requires a human-approved proof on the host ledger bound to the routine's current content hash (INV-2961). | No outbound sends declared. | Prose, wildcards (`*`, `all`, `any`), unknown actions, or missing `<action>:<channel>:<target>` parts. |
| `escalate` | Where failures, blocks, and stalls go — `owner` (default), `admins`, or an operator-approved internal chatKey (`feishu:oc_…`). Kept separate from business `deliver` so error alerts never pollute customer rooms (INV-2960). | `owner` (falls back to admins when the agent has no owner). | — |
| `install` | A shell line, run in the skill's own directory, that installs the tool the skill needs into the box's kept volumes (§2a). Kept as written: quotes and `#` are the shell's. | — | Without `installed`. |
| `installed` | A shell line that exits 0 once the tool is installed (§2a). | — | Without `install`. |
| `sign_in` | The name of what the person signs in to themselves, e.g. `DingTalk` (§2a). | — | Without `sign_in_start` and `signed_in`. |
| `sign_in_start` | A shell line that starts the sign-in and prints its link or code for the person (§2a). | — | Without `sign_in`. |
| `signed_in` | A shell line that exits 0 once the person has signed in (§2a). | — | Without `sign_in`. |
| `on_boot` | A shell line run once each time the box connects — a reboot, a recreate, an image upgrade (§2b). It must finish. It is not an agent turn. | — | The line names nothing a rebuild keeps (§2b). |
| `daemon` | A shell line the host keeps running in the box. Started when the box connects, and again when it exits (§2b). | — | The line names nothing a rebuild keeps (§2b). |
| `progress_report` | `offsets` lets a local daemon show its latest sample in Jobs duty and the skills page. Use one line in `$LUMENBOX_TOOLS/state/<slug>/progress.json` with `service` (slug), `observedAt` (Unix ms), `source` and `processed` (nonnegative positions in the same continuous stream). Only report contiguous progress. A sample is historical and self-reported. Check delivery separately. | Off | Other values ignored. |
| `restart` | `always` brings the daemon back after it exits. `no` starts it once per connect. | `always` when `daemon` is set. | Any other word, or set without `daemon`. |

The operator lists permitted notice destinations in `$AGENTBOX_HOME/routine-notices.json`, outside the skill volume. Each JSON array item identifies one room, agent, Box and routine. For example, `[{"boxId":"box-1","agent":"agent-id","slug":"watch","purpose":"escalate","chatKey":"feishu:oc_ops"}]` authorizes failure, stall and recovery notices. Use `"purpose":"lifecycle"` separately to allow end and idle notices to the room named by `deliver`. Changes apply to new notices. If the file is missing or unreadable, or no row matches, the agent’s owner is notified instead. Without a unique owner, administrators receive a reminder to check Automations. This file does not grant business delivery permissions.

A live run may use the agent’s existing collaboration tools unless restricted by the skill or agent.
Forks and teammates inherit the tool intersection. Teammates keep their own identity and
policy. A teammate needs both its own approval and the originator’s for a declared routine’s
unrestricted shell launch. Unbound background triggers retain their previous limits.

In routine shell calls, create `"$LUMENBOX_ROUTINE_STATE"` with `mkdir -p` for mutable logs,
cursors and caches. This durable path is scoped to the box and routine. Move existing state
there and update its writers before approving the new version. Treat state as data, never code.
All files inside the skill folder still count towards its approved version, regardless of extension.

For a skill using host delivery (`outbound`), the host can check the exact destination on a
structured send. It cannot identify a CLI recipient. Pending full approval of this version,
sandbox commands and prechecks run with networking disabled. Tools that can transmit data,
including remote reads, browser actions, MCP and document writes, require the current grants.
Use `network: true` to require network
access before starting. An unmet requirement blocks the run without creating a draft.
A grant never overrides the agent’s command policy. Skills without host delivery retain
their own CLI and their existing command policy. A successful exit alone proves no delivery.

The host remembers a declared route requirement per box and routine across restarts, even
before the first approval. Deleting the last declaration leaves the restriction in place.
After reviewing the files, the signed-in owner can remove it under Automation → Outbound
permissions when the routine is idle. This retires old grants and restores ordinary command
permissions, including network access. The action sends nothing. If a send lacks confirmation,
check the recipient’s receipt. The same run holds another send to that destination for the
same action even when its wording changes.

Advice that never refuses (`authoringHints`, shown for a skill with `authored_by`): a
description that says what but not when, and an unattended skill whose body points at "the
above" — a run sees none of the conversation it was written in.

`skill.yaml` beside `SKILL.md` is a separate, optional contract on which parts of a skill an
agent may rewrite (`skill-contract.ts`); a skill without it is unaffected.

## 2a. A tool to install and a sign-in only the person can do (INV-2222, docs/109 §5)

The image does not carry every tool an organisation uses. A skill that needs one says so with the
five keys above: two shell lines for the tool (`install`, `installed`) and a name and two shell lines
for the sign-in (`sign_in`, `sign_in_start`, `signed_in`). Each line is run in the skill's own
directory with `LUMENBOX_WORK` exported as the box's work directory — `/home/box/work` on the
image, the box's own on a host box — and `LUMENBOX_TOOLS` as the tools directory in it
(`<work>/.lumenbox/tools`, `toolsDir` in `src/host/box-paths.ts`), so one skill names a kept place
on every kind of box.

- **What survives an image update** is the work volume and `~/.config` (docs/12 §1; both are
  volumes in `src/box/docker.ts` and in the Kubernetes pod, `src/control/kube-box.ts`). A host box
  has only its work directory.
- **Where a tool goes (INV-2745): one place for each part.** The program in
  `$LUMENBOX_TOOLS/bin/<name>` (on PATH in the image, INV-2732; `npm -g` and `uv tool install` land
  in the same directory). Its sign-in and settings in `$LUMENBOX_TOOLS/state/<slug>`, which is made
  before each line runs, or in `~/.config` for a tool that follows XDG — never the `~/.<name>` a tool
  picks by itself, which a rebuild loses even when the program survived. A wrapper `scripts/<name>`
  in the skill sets the tool's config-directory variable to that state directory and `exec`s the
  program; the skill's lines and its body run the wrapper. `installed:` checks the program and
  `signed_in:` the state. The example is `src/host/fixtures/org-skill-hello`. An agent installing a
  program for itself is told the same in the box section of its prompt.
- **Checked at publish, not refused.** An install line, or the script it runs, that uses `sudo`, a
  system package manager, a pip install with no target, a system directory, or a place in the home
  directory that is neither `work` nor `.config` (a tool's state in `~/.<name>`) is published with a
  warning the Admin sees (`setupWarnings`, `src/host/org-skill-setup.ts`). A line of shell cannot be
  read for certain, so it is never a refusal.
- **Nothing runs in a box until its person agrees** (decided 2026-11-28). A personal box holds its
  member's own sign-ins, and an Admin cannot enter it; a required skill whose lines ran there by
  themselves would be an Admin's code over everybody's credentials. So, per box and per skill, the
  host keeps a consent to one *digest of the lines* (`install`, `installed`, `sign_in`,
  `sign_in_start`, `signed_in`). A new version whose lines changed needs a new yes; one that changed
  only its text does not. Before a yes, neither the host's checks nor the agent runs any of it.
- **Who answers.** For a personal box, its owner and nobody else — an Admin included. For a box
  several people share, an Admin who may enter it: their yes is the organisation's own decision
  there. The answer is the person's own message `agree <slug>` / `decline <slug>` (also `同意` /
  `拒绝`) — read from the message as admitted, with its authenticated principal; a synthetic message,
  a routine's, an agent's or anybody else's is not an answer — or the buttons on Settings → Mine,
  which show the exact lines, who published which version, and where it stands.
- **Asked once per version.** Until an answer, the box's skills index shows what the skill would
  run, who published which version, and how to answer, and says nothing of it runs before that.
  Once a turn a person opened has carried the question, it is not asked again for those lines; the
  person can answer later in Settings → Mine. A no is remembered and nothing more is done about it;
  the Admin's page counts who agreed and who waits, and names who declined.
- **What is owed, and said once.** After a yes — at once, in the turn that said it, and after every
  sync — the host runs that skill's `installed` and `signed_in` there. What is not done is added to
  that box's index with the exact lines to run, until a turn a person opened has carried it; then it
  is not said again in that box, done or not.
- **The record.** `org-skill-setup.jsonl`: each yes and no (who, box, skill, version, digest, by
  chat or page), each question asked and each set-up told. `agentbox audit export` carries a box's.
- **Who does what.** The agent runs an install. A sign-in is the person's act: the agent starts it
  and gives the person the link or code it prints, or hands over the desktop, and never asks for or
  types a password (docs/15). The index says that in the sentence that introduces what is owed.
- **Delegated engines** read the box's own skills directory (each engine's skills directory is a
  link to it, in the image). So each organisation skill is also linked into it as
  `<skills>/<slug>` → `../.lumenbox/org-skills/<slug>`, wherever the box has no skill of that name,
  and the links go when the skill is withdrawn. An engine reads it through the link and cannot
  write it: the modes are the target's. LumenBox's own loader lists directories, not links, so it
  meets each skill once, where it really is.
- **Every skill in the box declares the same way** (INV-2746). A box's own skill — written here, brought by a
  template, a hub package, or put there by a tool — carries the same keys and is checked the same way: when the
  box connects (and on every sync of an organisation's box) and at the end of a turn that carried what is owed,
  a timed run's included. It asks no consent: the box's person or their agent put it there, so the host runs
  its check lines as they are. The install line is still the agent's to run, never the host's. Its owed lines
  are under their own head in the index.
- **Three states, three actions.** `installed:` failing is *not installed*: the agent runs the install line.
  `signed_in:` failing is *not signed in*: only the person can; the agent starts the sign-in, gives them its link
  or code, and stops. `signed_in:` exiting 77 (EX_NOPERM) is *not permitted*: signed in to an account without
  the access the skill needs, which only an Admin of that service can grant. A timed run's index carries the
  same lines; only a turn a person opened writes them down as told.
- **Writing one.** A skill that needs an outside program declares `install:` + `installed:`; one that needs a
  sign-in declares the three sign-in keys; the checks cover both the program and its saved state. The
  skill-authoring starter and a teaching draft say so, and turn a `command -v X || install X` in a body into
  the two keys.

## 2b. A process that has to be up

A schedule fires when a clock says so, and a missed window is not caught up. That is right for a
morning brief. It is wrong for a listener: the box restarts, the process is gone, and nothing
starts it until the next window.

A box's own skill says what has to be up. The starter skill `skill-authoring` teaches this
(`If it has to be running`). On every turn the skills index names that part and tells the agent
to read the skill before writing one. A box without that skill is told the same rule in the index.

- `on_boot` runs once each time the box connects. A reboot, a recreate, and an image upgrade are
  each a connect. The line must finish; the host waits 60 seconds. It repairs what the volume
  holds. It does not start an agent turn.
- `daemon` is a process the host keeps running inside the box, started on that same connect.
  `restart: always`, which is the default, starts it again after it exits. `restart: no` starts
  it once per connect and leaves it.
- The daemon starts only after `on_boot` has exited 0 for this connect. A failing `on_boot` is
  tried again after 10 seconds, then 20, then 40, and at most every five minutes, until it exits
  0. A daemon that fails to start waits the same way. The host looks again about every 30 seconds,
  and again when the box connects. This is not a catch-up of missed cron windows.

The declaration is in `SKILL.md`, which lives on the work volume, so it is still there after an
image upgrade. The program has to be too. A line is refused when the skill is read unless it
names one of these: a script in the skill's own directory (`scripts/listen.sh`, `./listen.sh`,
`listen.sh`); a program or a path under `$LUMENBOX_TOOLS` or `$LUMENBOX_WORK`; state under
`~/.config`. A bare `dws event listen`, a path under `/usr/local/bin`, and a sign-in in
`~/.<name>` are refused, because the next image does not have them. The same places are what an
install must use (§2a). `sudo`, a system package manager, and a system directory in these lines
are a warning, the same warning an install gets (`setupWarnings`).

The host starts the line. There is no second init system inside the box
(`src/host/skill-residence.ts`). It wraps the daemon in `flock` on
`$LUMENBOX_TOOLS/state/<slug>/daemon.lock`. A process that outlived the daemon inside the box
still holds the lock, so a second start does not run a second copy. A new container holds
nothing, so the same line starts again. The job is owned by `host:residence:<slug>`, which is
not one agent's job slot.

An organisation skill may not declare these keys. Published to everybody, it would start a
process in every box. Publish the program and its install, and let each box's own skill declare
`on_boot` and `daemon`. A host box is the person's own computer and is not supervised from here.
The host rechecks the connection and skill before issuing each launch. If the skill is
paused, switched to `off` or `observe`, replaced or unreadable, the host skips that launch.
Changing the boot line or its directory requires a fresh successful boot before launch.
A competing starter exits immediately if the lock is held. Pausing prevents future starts.
It does not terminate a process already running. With the local daemon declaration still in
place, `mode: off` or `mode: observe` also asks the host to stop its matching running jobs
on reconciliation. The host addresses each job by ID on the same Box. Verify exit before
removing the declaration. A missing job alone cannot rule out an orphan holding the lock.
Stopping leaves the work volume and checkpoints intact.

For a source with consecutive numbers, a service using `progress_report: offsets` can
include `nextReceived` in its one-line progress report. This is the smallest buffered
sequence after the contiguous processed position, in the same stream and epoch.
With `processed: 1` and `source: 5`, a first buffered event of 4 identifies a gap at
2–3. A first buffered event of 2 shows backlog. Omit the field if unknown. Only the
service knows how to query its source, deduplicate on replay and close the gap.
Keep the cursor before a missing event even when the source has discarded its history.
Processing gives no evidence of external delivery.

A service that periodically samples its source even while idle can include `nextCheckBy`
in Unix milliseconds after `observedAt`, allowing for normal polling delays. Only renew it on
a fresh observation. Once overdue, the next inspection shows the last positions as historical
and marks current progress unknown. Check the source and consumer independently before
restarting. An event-only listener without a polling deadline should omit this field.

## 3. Where skills come from

All three end up as the same thing: a directory under `SKILLS_DIR`. Nothing is installed by
a second mechanism.

1. **Shipped with LumenBox.** The *starters* (`STARTERS` in `starter-skills.ts`, listed with
   their evals by `starterSkillsWithEvals()`) are ours. The *hub packages*
   (`src/host/catalog-data/skills/*/SKILL.md`, listed by `hubSkillSlugs()`) are standard
   skill-hub packages copied as-is, with provenance in `catalog-data/SOURCE.md` and in each
   package's own frontmatter. Both are seeded into every box, once per skill, with
   `SKILLS_DIR/.seeded` recording what was offered and a digest of which version. A person who
   deleted a shipped skill deleted it; a starter we have fixed replaces the old copy only if
   nobody edited it, and an edited copy is left alone and said so. Hub packages are offered once
   and never updated. `export-template` is seeded only where template sharing is on.
2. **Written here.** An agent writes one with `write_file` the moment it works something out,
   and a person edits one in the files view. A demonstration a person recorded becomes a
   teaching draft that a person publishes (docs/56).
3. **Brought in.** `agentbox skills import <dir>` reads `SKILL.md` folders from another agent
   host or a recording tool; each becomes a teaching draft, never an installed skill, with the
   frontmatter reduced to ours (`skill-import.ts`). A template's skills are written by the
   importing bot on its setup turn (docs/29).

## 4. Skills and routines

For `deliver: main`, the final reply normally supplies the report. To send a prepared Markdown
report, read it in full with an already available `read_file` and give its returned path as
`mainReport` on `ReportRoutineOutcome` with `outcome: done`. The host uses that read from this
run and keeps a downloadable copy under the main conversation after redaction. If the path
does not match the latest full Markdown read, the tool asks for the report in the final reply.
A failed copy leaves the text available. A local file or an outbox entry alone proves no delivery.
The result ledger records the copy separately from delivery of the text.

For a scheduled window with `deliver: main` and `deliver_when: always`, a normally
completed turn can also select a finished report with `blocked` or `failed` when another
operation could not finish. Include the limitation in the report. The outcome stands.
Without a matching selection the owner gets only the status. Other chats never receive
that report.

**A routine is a skill with a `schedule:` or a `trigger:`.** No second object and no second
store: the difference between a recipe and an automation is a line of frontmatter. All of
them are listed in the web app's Automations tab, and their runs go through the ordinary turn:
the routine's agent, the policy gate, the budget, the same records. Runs of one routine never
overlap. Listener and webhook events wait individually. Overlapping recurring timers keep
one follow-up by default. Sampling routines can specify `overlap: skip`. A host restart
preserves a recorded follow-up, without inventing work for downtime. The timer supplies
the first and last observed trigger and the count. Check actual coverage against the skill's
own durable progress. A missed trigger alone cannot prove a business operation is outstanding.
Automations reports runs that finished after their next scheduled time among up to 20
recently finished recurring runs. This is a timing signal only. It never stops a run or
confirms an external delivery. Where a host send receipt exists, run history also
reports time from the observed trigger (including queue time) to the last channel delivery
receipt. Manual verification, process exits and model text supply no delivery timestamp.
A timer observes a window, not the upstream business event's exact arrival time.

Two switches, for two different reasons:

- **`paused: true`** is the person's switch. A routine that arrived from a template starts
  paused — the host writes the line if the importing bot forgot it — and the agent does not
  remove it. The tick, the listener and the webhook all skip a paused routine, and "Run now"
  refuses it. The Automations row turns it on (`POST /api/schedules/resume|pause`); resume
  refuses while a `{placeholder}` from the template is still in the file.
- **`mode`** is how far a routine is trusted to act (INV-1458). `off` is never evaluated.
  `observe` records "would have run as …" at every trigger — schedule, listener match, webhook
  call — on the run history and `policy.jsonl`, and runs nothing and tells no chat. `auto`
  runs. A routine an agent creates starts in `observe`, and the host is what holds that
  (`routine-written.ts`, INV-2654): when an agent's tool call writes a file that becomes a
  routine — it was not there, or had no schedule and no trigger — and says no `mode:`, the host
  writes `mode: observe` into the file. A routine that was already there keeps the mode it had
  through an agent's rewrite, including none, so absent still means `auto` for every file on
  disk and nothing changes at an upgrade. The Automations row switches it
  (`POST /api/schedules/mode`). "Run now" is a person's explicit act and runs in any mode.
- **`until`, `max_runs`, `for`** are when a scheduled routine is over (`routine-end.ts`,
  INV-2654). The tick reads them against the clock, the run ledger's count of timed runs and the
  board, and does not run a routine that has reached one. The first time, it writes one `ended`
  line to the run ledger, closes any stall, leaves one closed entry on the exception list and
  tells the chat the routine reports to — else its agent's person, else the Admins — once. An
  ended routine is not held and not paused: changing the line in its file has it back at its
  next window. "Run now" refuses it. A recurring routine an agent creates with none of the three
  is reminded once in the write's result, and not refused.
- **`service-review`** (INV-3951) opts a scheduled check into service supervision. Use a
  dedicated routine with a stable slug in its Box, an assigned runner, a goal in `because`
  and verification instructions in the body. It can check an independently managed program.
  This neither starts the program nor changes its permissions. For example:

  ```yaml
  schedule: "@every 1h"
  check: probe.sh
  service-review: 6
  ```

  Use the normal check trial and the same policy gate. End the probe with a single line such as
  `skip: {"window":"w2","version":"v1","expected":8,"processed":8,"artifact":"a1","receipt":"r2"}`.
  Use `run:` with the same format for early investigation. This format is separate from alert ID checks.
  Keep the JSON within 300 characters. Include window and version. Optional artifact, receipt
  and recovery are references. Each reference uses 1–80 ASCII letters, digits or `_.:@/-`.
  Optional expected, processed and gaps are nonnegative safe integers. Never include secrets.
  References are claims by the check. Verify actual effects separately before retrying writes.

  A missing or malformed sample also requests investigation. With a valid quiet sample,
  the sixth checked window in this example gives the runner a review even if the probe keeps
  saying skip. Count from the last successful checked turn for this runner using the run ledger.
  A paused or held routine stays paused or held. Missed windows do not count as checks.
  `ReadHistory` with `runs=:services` lists the current runner's responsibilities, including
  paused reviews. Use `runs=:services/slug` for retained samples from that runner in that Box,
  and `runs=slug/runId` for the associated execution and host receipts. No retained sample
  means the evidence is unavailable. It cannot prove service failure or successful delivery.

- **`check`** is the routine's own answer to "is there anything new" (`routine-check.ts`,
  INV-2653), asked before a timed window and without a model call. The host runs the script in
  the routine's box as `sh <script> <dir>` (an executable file runs itself), from the skill's
  folder, with 30 seconds to finish. `<dir>` is `<work>/.lumenbox/routine-state/<slug>`: the
  script's own, under the work directory, so what it saw last time outlives a rebuild of the
  box. During a trial the host sets `LUMENBOX_CHECK_TRIAL=1` and uses a scratch directory.
  Its last line of output is the answer:
  - `skip`, or `skip: <note>` — nothing changed. One `unchanged` line on the run ledger and no
    turn. It is not a skip, so it is no stall; not a failure, so it is not in the failure streak;
    and not a run, so it is not one of `max_runs`.
  - `run`, or `run: <what is new>` — the turn starts, and its opening carries the line as the
    host's note, cut to one line of 300 characters and marked as the script's output, not an
    instruction.
  - The alert convention is `run: N new alerts: <ids>`. N counts space-separated IDs.
    The host tracks these until handled. Include the handled IDs in `alertIds` when reporting
    an outcome. With several overdue IDs, an unqualified success leaves the entire backlog due.
    The alert loop skips IDs over 269 bytes and saves the current source output at `$1/current`.
  - anything else — a non-zero exit, a timeout, another last line, a box that is not connected, a
    refusal by the gate — is the check failing. **A failing check runs the turn**, and both the
    turn and its line on the run list say the check failed and why: a broken script is never the
    reason a routine went quiet. Failing as many times in a row as pause a routine (§4, K) skips
    that window and holds the routine with `check_failing`, said like any other hold, because a
    broken check costs the whole turn at every window again.

  What a check found is owed until a run of the routine ends done or noop (INV-3004). A turn that
  never started, was cut off by an urgent event, failed, was blocked, stopped part-way or ended
  without saying how it went has not handled the change, and the script's cursor is already past it:
  the next run, whatever starts it, is told, and the next window runs whatever the check answers then.

  The check stands before a timed window only. A call to the routine's URL, a matching message,
  "Run now" and the host's retry are each their own reason to run, so an urgent event (docs/118)
  never waits on a script.

  It is relied on only once it has been tried and seen to answer both ways. Until then a window
  is skipped with `check_untried` — an ordinary stall, told once, with the way out — and the
  script is not run against the routine's own directory. `POST /api/schedules/check` (the
  Automations row's *Try the check*, a driver's call) runs it twice against an empty directory
  under `/tmp`: with nothing seen, and again straight after. A script that keeps a cursor says
  `run` and then `skip`; one that keeps nothing is tried again when the world differs. Each
  answer is a `tried` line on the run ledger, which is what makes the check relied on, across a
  restart too. The proof belongs to the routine's name, not to the script's bytes: a script
  rewritten afterwards is not tried again by the host.

  It has the routine's authority and no more. It runs as the agent the routine runs as, in that
  agent's box and under its sandbox, after the policy gate has been asked for that agent's `bash`
  with the exact line (so a rule that refuses or asks for the agent's shell refuses or asks here,
  and each check is a row on the policy ledger); for a custom script outside `handling: read-only`, only where the routine’s `allowed-tools` name
  `bash` or name nothing; and never on a box that is the person's own machine. It has no tools,
  no model and none of the turn's granted secrets. A host that cannot run it treats it as failing.

What a webhook URL is and how its secret is kept is docs/44; the secret is never in the skill
file, because skill files travel. What may and may not travel with a routine in a template —
and which of its values become `{placeholders}` — is docs/29.

### Running without file tools

When a scheduled task, listener or webhook lacks `read_file`, the host supplies the
installed routine body with the turn, using the current runner’s visible skills in
that Box. This does not grant access to helper files or make a missing skill visible.
A missing body is reported as a gap. Keep the instructions needed for a tool-limited
run in the body itself. With file access the routine still reads its file as usual.

## Who a routine runs as

Each routine has one record of the agent it runs as, kept by the host (`routine-runners.jsonl`,
`src/host/routine-binding.ts`): the sandbox, the routine's folder name, the agent's id, who decided
(an agent, a person or the host, said as such) and when. The scheduler, a run by hand, a webhook,
a listener and every page read that record and nothing else. Who created the folder and who last
wrote into it are not consulted; the write ledger (`skill-provenance.jsonl`) is kept as an
observation only.

The file says what a routine does. The record says who runs it. Once a record exists the file's
`agent:` line is not read again to decide a runner, and no save changes the record.

A record is written in three places:

- **An agent makes a routine.** When an agent first writes a routine's `SKILL.md` (by a file tool,
  or by a shell command the host compared before and after), the file's `agent:` line is its
  request, read once. Naming itself, by id or by the name it has that day, sets the routine to run
  as it. Naming nobody sets it to follow the sandbox's default agent. Naming another agent decides
  nothing: the routine has no record and is refused with the way out. The same holds for an
  agent's save of a routine nobody has decided for yet. Any later save, by anyone, decides nothing.
- **A person makes a routine on the page.** It is set to run as the agent it was made for, which
  is the sandbox's default agent at that moment, and stays with that agent if the default changes.
- **A person assigns a runner.** `POST /api/schedules/runner` with `slug`, `boxId` and `agentId`
  (empty `agentId`: follow the sandbox's default agent, which is a decision and is recorded as
  one). The person must direct the agent they name, and the agent the routine is set to run as now
  when there is one. This is also how a routine's runner is changed after it was made.

A record that names no agent and no record at all are different facts. The first means somebody
decided the routine follows the default agent, whatever its file says. The second means nobody
has decided, and the file's request is honoured only if it asks for the default agent.

What follows from that, case by case:

| What happens | Result |
|---|---|
| Another agent edits any file in the folder, by any means | The runner does not change. Approvals to send outward are still tied to the folder's content and are asked for again (`routine-grants.ts`). |
| Any agent, the routine's own included, changes the `agent:` line or removes it | The runner does not change. |
| The routine's agent is renamed and goes on editing a file that still carries its old name | The runner does not change and the routine keeps running. |
| A person sets it back to the default agent while the file still names another | It runs as the default agent, and follows the default when that changes. |
| The folder is copied | The copy is a new routine with no record. If its file names an agent other than the default it does not run, and the refusal says how to set one; without the line it runs as the default agent. A copy made by an agent through a tool or a compared shell command is that agent's new routine. |
| The folder is removed and a routine is made again under the same name | A new routine: the record is replaced by what its maker may decide, and dropped when the maker names another agent. One recreated by hand, unseen by the host, keeps the old record until somebody assigns another. |
| The agent is renamed | Nothing changes: the record holds the id. A newcomer taking the old name takes no routine. |
| The sandbox's default agent changes | Routines set to an agent keep it. Routines set to follow the default, and routines nobody decided for, follow the new default. |
| The agent is removed or hidden | The routine does not run and says so, until a person assigns another. |
| A routine with no record names an agent in its file | It runs only if that agent is the default. Naming another agent would borrow its permissions. |

A heartbeat is the host's own routine for one agent and runs as that agent. A skill folder cannot
take a heartbeat's name.

**Upgrade.** The first time a sandbox's routines are read after this record exists, each routine
whose file names an agent is given the agent that was running it: the named agent when it is the
default, was the recorded writer, or ran it last; or, when the name no longer resolves, the agent
of its last run. A routine that was being refused gets no record and stays refused. This happens
once per sandbox and is marked in the file.

**What the host does not guarantee.** Agents in one sandbox share its files. The record says who
runs a routine, not that its content is what that agent wrote: another agent in the sandbox can
change what the routine's files say, and the routine then runs the changed content as its recorded
agent, with that agent's permissions. The sends the host itself performs for a routine (its declared
outward routes) stay tied to the content a person approved and are asked for again when it changes.
That is all the re-approval covers: anything else the changed content does from inside the sandbox,
other network use included, is not asked for again. This is the trust boundary of a shared sandbox;
agents that must not be able to change each other's routines belong in different sandboxes.
