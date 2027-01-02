<!-- doc: 111-organisation-administration
     title: Administering an organisation: who may do what, what is recorded, and the Admin's console
     family: spec
     status: current
     domain: organisation-administration
     updated: 2026-12-27
-->
# Administering an organisation: who may do what, what is recorded, and the Admin's console

An organisation installation is run by its Admins for people who did not choose them. A member
hands their agent their own sign-ins (docs/109 §1); an Admin can let them in, give them a box,
publish what every box uses, and stop things. This document says what an Admin may and may not
do, what the installation writes down about it, how an Admin uses it, and what is not true yet.

It owns the **organisation's administration and audit**. Who the roles and gates are is
docs/22's (`identity-and-authority`); how people join is docs/109's; what holds off loopback is
docs/106 §5's; how each record is stored is docs/05's. Where this document cites them it does not
restate them. Facts are from `origin/main` at 72bb432f (2026-11-29); §8 says what is not built.

## 1. The trust model

| Party | Trusted for | Not trusted for |
|---|---|---|
| **Admin** | Who is in the organisation and at which role; what the organisation provides (models, channels, quotas, organisation skills and knowledge); stopping and removing things | What is inside a member's personal box: its conversations, memory, files and sign-ins |
| **Member** (driver) | Their own box, their own agents, what they ask for | Anything in a box they are not a member of |
| **Viewer** | Watching what they are shown | Instructing any agent |
| **Agent** | The work it was asked to do, inside its box, under the policy gate | Anything outside its box; acting for a person other than its own |
| **The operator** (whoever runs the server process and holds its home directory) | Everything — they hold the disk | — this is the one party the software cannot constrain; §6 says what they leave behind |
| **The vendor** (DingTalk, Feishu) | Who a person is (sign-in, directory) | What a person may do here (an Admin's activation decides) |

Three rules follow, and every capability in §2 is checked against them:

1. **Box reach is the outer boundary; some actions also need a person.** An Admin enters a personal box only as its owner
   would allow; `mayEnterBox` has no Admin exception (docs/22 §0; `src/box/membership.ts`).
   Seeing that a box exists, its owner, state and size is administration; reading what is in it
   is not.
2. **Nothing the organisation pushes runs in a person's box without that person's yes** — an
   organisation skill's commands, a template's setup, a routine (decided 2026-11-28; docs/109 §5).
3. **Every act that changes who may do what, or reaches into a person's box, is written down**
   in a ledger the Admins cannot edit from the page and the audit export carries.

## 2. What an Admin may do, and may not

### 2.1 May (organisation installation)

| Area | Acts | Recorded (today) |
|---|---|---|
| People | Activate a person or a department (not a department as Admins); approve or dismiss a request; set a role; remove a person; end one sign-in or all of a person's sessions; issue an invite code | Activations: `activations.jsonl`. A person added (also by approving a knock), a role, a sign-in linked or taken, a removal, a sign-out, a desktop installation's people merged: `administration.jsonl`. An invite: `tokens.jsonl` |
| Directory | Sync now; confirm or dismiss a held sync | `activations.jsonl` |
| Channels | Add, edit, remove a door (its credentials by the door's name); public address; connectors | `administration.jsonl` (`channel.*`, `connector.connect`) |
| Boxes | See every personal box (owner, state, image, age, quota); stop, keep, delete, recover; update images; limits; attach and detach shared boxes and nodes | `administration.jsonl`: personal-box acts (INV-2298), attach, update (who it is for), detach, revoke, image update, limits, reset, deleting an agent stranded in a box that cannot run here. `tokens.jsonl`: a connection code, a box token's rotation, a node enrolled and revoked |
| Quotas | Default, per department, per person | `administration.jsonl` (`quota.*`) |
| Organisation knowledge | Review, publish, correct | `org-knowledge.jsonl`, `receipts.jsonl` |
| Organisation skills | Publish, update, withdraw, mark required; review members' offers | `org-skills.jsonl` |
| Models and spend | Provider keys (by variable name), fallbacks, the supervisor's key and settings, spend limits, push allowance, how far unattended work goes, pausing and resuming an agent | `administration.jsonl` (`model.*`, `supervision.*`, `spend.*`, `agent.pause`, `agent.resume`) |
| Policy | Rules, scopes, bundles, hooks, the vault's entries (never their values), what every agent is told (prompt parts, approved teaching), team-memory review | `administration.jsonl` (`policy.*`, `vault.*`, `prompt.part`, `teaching.*`, `memory.team-review*`); a webhook's secret rotated or its previous one revoked: `tokens.jsonl`; reads of a secret: `vault-audit.jsonl` |
| Guests | Who an agent answers in group chats, the daily cap, the window, collections and ticks, public knowledge (by title), holds, approving or discarding a held answer | `administration.jsonl` (`guest.*`) |
| Diagnostics | A heap snapshot, which holds everything the process holds | `administration.jsonl` (`diagnostics.heap-snapshot`) |
| Work | Use System → Manage everything that runs to stop or disable reachable work within the scope below. Settle a held reply only when it is their own or unclaimed | `administration.jsonl` (`work.dispose` before anything is barred; `work.dispose-result` with each item's outcome; `delivery.send`, `delivery.discard`) |
| Audit | Export the organisation's audit for a window (§3.1) | `administration.jsonl` (`audit.export`) |
| Tokens | Mint a side-door or client token, show a pairing code, sign a device in; revoke anybody's | `tokens.jsonl`: a mint's line before the credential exists, refused when it cannot be written; a revocation's after it, logged when it cannot be (§7) |
| Watching | Spend, network events, behaviour audit, guest audit, and operational facts about members' waits (Settings → Team → Member waits) | — |

### 2.2 May not

| An Admin may not | Enforced by | State |
|---|---|---|
| Enter a personal box, read its conversations, files or memory by virtue of their role | `mayEnterBox`, `mayReadBox`, `mayReadAgent`, task and memory reach | Shared-box membership is not Admin authority; it grants ordinary access to shared work |
| Make a personal box theirs | `personal-box-routes.ts` refuses the Admin as recipient (`personal-box-transfer-self`); a box whose owner can still sign in moves only on their yes | Holds (INV-2298); every act is written first |
| Run work as the member who owns it | The owner's answer, not the Admin role, advances personal waits; organisation skills ask the owner (docs/109 §5) | Installation controls can still stop work and revoke security access |
| See a secret's value | `Vault.list()` omits values; export redacts | Holds |
| Act as another person | No impersonation route; tokens are minted for the caller | Holds |
| Activate a department as Admins; remove the last Admin; let a sync remove the last Admin | `activation-routes.ts`, `people-routes.ts` | Holds |

#### Entrance and ownership matrix

Use this table for the page, HTTP APIs, client API and channel actions. A Member below is a
driver; a Viewer has no answer or mutation right. An Admin who owns a wait uses the same
actions as a Member. Box membership alone does not confer ownership of another person's wait,
even in a Shared box. Ownership is what was recorded when the wait was made: the person whose
message started the turn that asked (a turn never carries two people's messages), else the
person of the work or task it was made for. Who is in the box later never changes it. A wait
with no recorded owner — a routine's or a heartbeat's, or a record from before owners were kept
— is answered by an Admin as the operator; its row under Needs you and its chat card say so, and
the card goes to an Admin. They cannot declare a wait unclaimed themselves. The page, the Client
API, a reply that did not go out and a chat card read one rule (`src/web/member-waits.ts`).

| Entrance (surface and authority) | Belongs to | What an Admin reads and does | What a Member reads and does |
|---|---|---|---|
| Admin console → System / setup, upgrade, exposure, provider, extensions, MCP servers, host restart and limits | Installation | Configure, reload and upgrade; configuration and status, not a key's value | Read only the catalogues and readiness used by their own setup |
| Settings → Doors; channels, knocks, directory sync and activation; connectors, guest budgets and held guest delivery; webhooks and browser site allowlist | Organisation or channel, not a member's private reply | Configure, revoke or rotate credentials; review a deliberately held **guest** response because the channel is the recipient | Use available doors and connectors; manage personal connections where supported |
| Settings → Boxes, nodes, enrolment and tokens; personal-box lifecycle, quota, image and recovery | Organisation infrastructure; contents belong to the box's members | Inventory, status and usage; administer lifecycle and security. Transfer only under the existing owner-confirmation rules | Enter and use boxes they belong to; use their personal desktop, files, recordings and browser |
| Settings → Team: roster, invitations, roles, scopes, policy bundles, prompt/teaching publication and organisation knowledge/skills | Organisation | Edit rules and membership; read material submitted for publication so it can be reviewed; never use publication as access to an unsubmitted private record | Manage own sign-ins and accept or decline changes that would run in their box |
| Settings → Team and Security: vault, secure store, browser sessions, grants, devices and tokens | Organisation credentials or their member/box holder | Maintain organisation credentials; see inventory and last use; revoke member credentials and sessions for security. Cannot read secret values or replace another member's credential | Save and remove own credentials, clear own browser sessions and manage own devices/tokens |
| Needs you, approval cards, `/api/policy`, `/api/approve`, `/api/deny`, inbox and chat consent | Person who requested the work | Agent, kind and time for another member's pending request; no arguments, edited text or answer. Standing grant metadata remains available for revocation. Can answer only their own or an unclaimed wait | Read and answer own pending consent; see own consent receipt |
| Needs you, Outbox drafts and inbox actions | Person who asked for the outgoing draft | Operational facts only; cannot read, edit, send or reject somebody else's draft. Unclaimed drafts are theirs to settle | Read, approve, edit or reject own drafts |
| Needs you, undelivered replies and delivery recovery | Person owed the reply, not the channel administrator | See agent, destination, time, delivery status and error; no reply or task title and no retry/discard for a member. Can act if unclaimed | Show, resend or discard own reply |
| Needs you, AskSecret and client inbox secret actions | Person asked for a setting or credential | Agent, kind and time only. May answer an unclaimed request, not a member's request | See and answer or dismiss own request; a saved credential goes into the vault under their grant |
| Needs you, desktop hand-back and its event; desktop links and streams | Person asked to take the desktop; the box's members for shared desktops | See another member's hand-back as an operational wait, not the instructions or the action. Can settle unclaimed hand-backs. No role-based access to a private desktop | Take and return own handover where their box permits access |
| This computer: attach a folder, set local rules, answer a folder request | Personal installation's desktop owner | Unavailable on an organisation installation | Unavailable on an organisation installation |
| Work board, deliverables, task checks, archive and Manage everything that runs | Task requester for answers; box's members for shared work; installation for safety controls | Cannot read private-box work or substitute for its requester. Scoped emergency stopping/pausing, check limits and archival maintenance are operational, not acceptance of results | Read and work on reachable work; answer, review or accept where they are the named party |
| Memory, team-memory review, corrections and publication | Personal box, shared box or organisation publication | Set the installation review policy. Read or decide a team-memory submission only within box reach; review published organisation material | Read memory in their own box; submit shared material through the normal workflow |
| Diagnostics, network/behaviour/guest audit and audit exports | Installation | Read operational and security ledgers. Diagnostic heap files are a host-operator exception: they remain on disk and can contain content; not a member-content viewer or download | No organisation-wide export or diagnostics control |

A personal installation has one Owner and retains its existing owner controls. The local
installation credential is a host operator identity, not a signed-in organisation Admin; protect
it as host access. A signed-in Admin has no extra ability to enter a member's personal box.
The client inbox sync feed uses the same ownership boundary for credential requests. Older
sync records that lack ownership are hidden; still-pending requests sync under their current owner.
Older box-wide standing approvals are not inherited by signed-in organisation members: the
next matching member action asks that member once for a new scoped decision. Admins can still
revoke the previous grants in the Permissions Ledger.

### 2.3 What a hand-over clears

A box handed to somebody else (docs/123 §4) moves whole: its files, agents, memory and routines
stay. The previous holder's sign-ins to outside services do not: the host clears them before the
new holder's agents next work there (`src/host/hand-over-clear.ts`, INV-2753). `PersonalBoxes.transfer`
marks the box (`handedFrom.clear: "pending"`); the clear is tried at once, again when the box next
connects, and before any turn of an agent in it, so a box handed over while stopped is cleared when
it starts. Afterwards every skill's check lines run again: a `signed_in:` that passed for the
previous holder fails, a new failure episode opens (INV-2744), and the agent offers the new holder
the sign-in. Four places are cleared, as the box's user, by one shell command:

| Place | What goes | What stays, and why |
|---|---|---|
| **tools** | `$LUMENBOX_TOOLS/state/*` — each skill's tool state, which is where its sign-in is kept (docs/93 §2a) | `$LUMENBOX_TOOLS/bin`: a program installed is the box's; only a sign-in is a person's |
| **config** | Every entry of the `~/.config` volume but two | `lumenbox/` — the box daemon's own state (`boxd-token.json`, its token rotation): the box's, and clearing it cuts the host off. The image's own entries (`/usr/local/share/agentbox/skel/.config`: desktop launchers, file-manager, dock and GTK settings) are removed and copied back, as every start does. The engines' links to the box's skills (`ENGINE_SKILL_LINKS`: `~/.config/opencode/skill`, `~/.claude/skills`, `~/.pi/agent/skills`, `~/.agents/skills`, each where its engine's home is) are made again in the same command, so an agent keeps its skills without a restart |
| **browser** | The browser profiles: `~/.config/box-chrome-<n>` (one per desktop) and the profiles `box-chrome` seeds a fresh one from (`~/.config/google-chrome`, `~/.config/chromium`, `~/chrome-profile`). The browsers running on them are stopped first, or they would write their cookies back from memory. The host's records of the sites imported into them (`browser-sessions.json`, INV-2731) go too, so `GET /api/browser-sessions` no longer lists them | — |
| **home** | The container's own layer of the home (INV-2755): every `~/.<name>` but the image's — `~/.ssh`, `~/.netrc`, `~/.docker`, `~/.gitconfig`, `~/.git-credentials`, `~/.npmrc`, `~/.aws`, the shells' histories and any tool's `~/.<name>` — and, inside the image's own, where a sign-in is kept: `~/.local/share/*` and `~/.local/state/*` (keyrings, a tool's `auth.json`), `~/.claude/.credentials.json`, `~/.pi/agent/auth.json` | What the image puts there (`HOME_KEPT`): `.config` (its own row), `.bashrc`, `.profile`, `.bash_logout`, `.npm`, `.cache`, `.local` (programs in `bin`, `lib`), the engines' homes `.claude`, `.pi`, `.agents` with the `skills` links the image made; and every entry without a leading dot, which is work, not a sign-in |

**Whole volume, not a list of tools** (decided with INV-2753). What is in `~/.config` was read off
the image and the code: the image's skel entries, the box daemon's `lumenbox/`, the browser
profiles, the shell history (`.bash_history`, which can hold a typed token), and whatever a tool
that follows XDG writes under its own name — `gh/hosts.yml` (a GitHub token), `dws/`, `git/config`
(who commits), a skill's tool that chose `~/.config/<name>` over `$LUMENBOX_TOOLS/state`. A tool's
settings and its sign-in sit in the same directory, often the same file, so there is no line to cut
between them per directory; and a list of credential directories is never complete. The previous
holder's settings go with their sign-ins: they were that person's too.

**The container's layer: cleared, not rebuilt** (decided with INV-2755). Nothing outside the two
volumes should hold state, so recreating the container at the hand-over was the other way. It costs
more than it clears: no box driver recreates a container (`PersonalBoxDriver` starts and removes;
recreating is remove-then-start, and start takes the installation's default image, so a hand-over
would also be an image update nobody confirmed); it stops every desktop, browser, job and routine in
the box; a rebuild refuses while a job runs and is said and confirmed first (`src/box/box-rebuild.ts`),
which a hand-over made by an Admin cannot be; it would run inside `turnOpening`, holding the new
holder's first turn for a container start; and it throws away what was installed with apt or sudo,
which is the box's, not the person's (the **tools** row keeps `bin` for the same reason). The clear
reaches the same credentials as the user of the box, in the same command, before the same turn. A
sweep, not a list, for the same reason as `~/.config`: everything that is not the image's goes.

The host writes one `personal-box.sign-ins-cleared` line to `administration.jsonl` (by `host`, the
box, `from` and `to`, and for each place whether it held anything: `cleared` or `nothing there`);
it is a revoking act (§3), and `audit export` carries it with the box. The box's page says what was
cleared, or that it is to be cleared before the agents next work.

**An organisation skill's consent does not lapse at a hand-over** (owner's decision, 2026-12-05,
INV-2755). A yes or a no to a skill's lines (docs/109 §5) is the box's, and stays: any rule that ends
it needs a time or an event to end it, and none is defined precisely. The hand-over is a boundary in
the record instead. At the hand-over the host writes a `handed-over` line to `org-skill-setup.jsonl`
(the box, when, from whom, to whom; `OrgSkillSetup.handedOver`), and the
`personal-box.sign-ins-cleared` line names each answer that stands from before it
(`kind: org-skill-consent`, the skill, `agreed` or `declined`, `kept`, by whom and when). Settings →
Mine shows such an answer as the previous holder's — "Ann agreed before the hand-over", with the
date — open, so the new holder sees it; they withdraw it with Decline there, or `decline <slug>` in
a chat, and from then on it is their own answer. The lines keep running until they do.

**Not cleared.** A sign-in a skill keeps elsewhere on the work volume (a check line may name
`$LUMENBOX_WORK/...`), which cannot be told from work; the engine homes under `<work>/.state/<agent>`,
which hold no credential (each delegation gets the relay's for its run); in the container's own
layer, a sign-in written into a file the image owns (a token exported in `~/.bashrc`), a file
without a leading dot in the home, and outside the home altogether (`/tmp`, anything put there with
sudo) — gone at the next rebuild; and the consent above, which stays and is shown as the previous
holder's. A hand-over made before this existed has no mark and is not cleared retroactively: the
new holder may have signed in since. Its page keeps the old warning.

## 3. What is recorded

**One question decides whether an act needs a ledger line:** does it change who may do what, or
reach into somebody else's box? If yes, it is an *audit act*, and an audit act is written to a
ledger with who, what, to whom, when and from where — never a credential — before it takes
effect, and appears in the audit export. The server's log is not a record: it is gone with the
process.

**Grants fail closed; revocations always take effect** (decided 2026-11-29, INV-2337). An act
that gives — a person added, a role raised, a sign-in linked, a credential minted, a setting
changed — is refused when its line cannot be written. An act that takes away — signing one
sign-in or all of a person's out, revoking a sign-in, removing a person, lowering a role,
revoking a token, a device or a box — takes effect anyway. The reason: a member can fill the
state volume (deliverables, messages, transcripts; `20Gi` by default, docs/108 §2.4), and if
taking their access away needed a line on that disk, filling it would keep them in. The one list
is `REVOKING_ACTS` and `revokes()` in `src/host/admin-ledger.ts`. A revocation's line that
cannot be written waits in memory, in order, and is written as soon as the file takes writes —
tried on every write and every thirty seconds — keeping `at` (when it happened) and adding
`recordedLate`. How many wait is kept in a small file made in advance (`<ledger>.unwritten`,
rewritten in place, so a full disk still takes it); a restart that loses them writes a
`ledger.lost` line with the count and logs it at start. A read-only disk takes even that, so
then the count is in the server's log only. While anything waits, Settings → Team says why the
file cannot be written (the disk full, read-only, not writable, failing) and how many lines
wait; the audit export's manifest lists the windows written late or lost (`gaps`).

| Ledger | Holds | In the export | Shown to an Admin |
|---|---|---|---|
| `sign-ins.jsonl` | Sign-ins that worked and that failed or were limited, with address and peer | Yes | Settings → Audit |
| `desktop-sessions.jsonl` | Who watched or drove which desktop, how long, whether input was sent | Yes | Settings → Audit |
| `administration.jsonl` | Every Admin act of §2.1 that has no ledger of its own, written before it takes effect: who, at which role, what, to whom or what, when, from which address and door (`src/host/admin-ledger.ts`) | Yes: a box's acts with that box, the rest with every box | Settings → Audit |
| `tokens.jsonl` | Credentials minted, revoked, rotated: side-door and client tokens, devices and pairing codes, invites, connection codes, box tokens, webhook secrets, node credentials | Yes | Settings → Audit |
| `activations.jsonl` | Activations, requests, enrolment, boxes asked for, leaving, held syncs | Yes | Settings → Audit |
| `org-skills.jsonl` | Publish, update, withdraw, require, an Admin's decision on a member's offer (members' consent is `org-skill-setup.jsonl`) | Yes (not the members' offers) | Settings → Audit |
| `org-knowledge.jsonl`, `receipts.jsonl` | Promotions, decisions, corrections | No | Memory review |
| `policy.jsonl` | Approvals asked, granted, revoked, used; stops; rule loads | Yes | Settings → Audit (approvals: asked, decided, used — not what they were about) |
| `vault-audit.jsonl` | Each read of a secret by an agent | Yes | Settings → Audit (the secret's name) |
| `memory-audit.jsonl` | Edits and withdrawals of memory, by whom | Yes, with the agent's box | Settings → Audit (who and whose agent, not the text) |
| `network-events.jsonl` | Egress decisions | Yes, the rotated generation (`.1`) and the live file | Yes |
| `usage.jsonl` | Tokens and cost per agent, box, person; sums of older rows in `usage.jsonl.history.jsonl` | Rows yes, sums no | System → Usage |
| `usage.jsonl.calls.jsonl` | How each model and tool call went: status, times, sizes; sums of older ones in `usage.jsonl.calls.jsonl.history.jsonl` | No | System → Health |
| Control plane `audit` table | Every act on the control plane's admin surface | Its own route | Its own page |

Which ledger each Admin route writes, or why it writes none, is a table the build checks
(`ADMIN_ROUTES` in `src/host/architecture-guard.test.ts`): an Admin route that changes state and is
not in it fails the build.

**Gaps** (§8): `org-knowledge` and `receipts` are not in the export.

### 3.2 The audit timeline

Settings → Audit shows the ledgers above that say who did what — `administration`, `sign-ins`,
`desktop-sessions`, `activations`, `org-skills`, `vault-audit`, `policy` (approvals only),
`memory-audit`, `tokens` — as one list, newest first, fifty lines a page (`GET /api/audit`, Admin
only; `src/host/audit-timeline.ts`). Each line is put the same way: who (a person, `operator`, or an
agent), what (`<area>.<verb>`, in words), to whom or what (a person, a sandbox, a secret, a door, a
skill, an agent — by name), before and after where that is a role or a setting, when, and from
where (address and door), with the ledger it came from. Filters: a person — who acted, who it was
done to, or whose personal sandbox it was, so "what happened around Ann" includes her agent's
reads of a secret — a sandbox, a kind of act (an area or one act) and the days of the window.
"Export this window" exports the whole window (§3.1), not only the filtered lines.

In an organisation this is the console's **Audit** page, for an Admin and for a member given the
audit duty; what ran inside a sandbox is the page beside it, **Sandbox activity**.

**Joining** (`src/host/audit-joining.ts`). A request and its answer are written before there is a
roster person, under the directory's own id. The timeline reads from the ledger itself which roster
person that became, so either person's name finds the request, the decision and a department's
approval that covered them, also for somebody turned down or removed since, whom the filter offers
as not a member. An approval shows the role given and the departments: for a whole department its
name, whether its sub-departments were in it, the head count, how many were in already, and the
first 50 people by name; for one person the departments the directory had them in then, kept on the
line from the version after 0.5.33. A line without them says nothing about them: no department is
read from today's directory. Before the same version the line kept the Admin's sign-in and not
their roster id. It is shown as written, with the name of whoever holds that sign-in now beside it
and said to be that, unless an Admin gave or took that sign-in since (`people.sign-in-link`,
`people.sign-in-revoke`, `people.add`): then no name is given. A second answer to a request that was
answered already changes nothing and leaves no line. Why somebody was declined is shown to Admins
only; with the audit duty one sees that they were, by whom and when.

It follows §5's two rules. A line shows nothing its reader could not see otherwise: a secret by
name, a sandbox by name, an approval as asked, decided or used but never the command it was about,
a memory edit as made but never its text; every value the config and the vault hold is redacted
from the reply as well. And it only reads: no route hides, edits or deletes a line. It reads every
ledger on each request and keeps only the filtered rows, so a narrow window is cheap and an
unfiltered year of a large organisation is not.

**Retention.** Records are append-only and kept; three are compacted with archives the export
reads (`policy`, `turns`, `ingress`), `usage` keeps, past 20,000 lines, the last 5,000 or 48 hours, whichever holds more, `network-events`
keeps one rotated generation. An organisation's retention period is not configurable today.

### 3.1 The organisation's audit package

An Admin exports the whole installation's audit for a time window from Settings → Audit; the
operator does the same with `lumenbox audit export --all [--from] [--to] [--out file.tar.gz]`
(`src/host/org-audit-export.ts`, `src/web/audit-export-routes.ts`). The export is an audit act:
`audit.export` (`subject` is the window, `<from>/<to>`) is written to `administration.jsonl`
before anything is read, and when it cannot be written nothing is exported. The page's request
answers a link that works once, for five minutes, for the Admin who asked; anybody who is not an
Admin is refused at both steps. The package is streamed from the ledgers to the download (or the
file): it is never copied to the server's disk, and never held whole in memory.

**What is in it** — one `.tar.gz` holding `audit/manifest.json` and one file per ledger, every
box together: `administration`, `tokens`, `sign-ins`, `desktop-sessions`, `activations`,
`org-skills` (members' offers too: an Admin reviews them), `org-skill-setup`, `policy`,
`vault-audit`, `memory-audit`, `network-events`, `usage`, `auto-review`, `answer-review`,
`delegate-calls`, `ingress` (`ORGANISATION_LEDGERS`). Every value the config and the vault hold,
and anything shaped like a credential, is redacted as in the per-box export, and the manifest
counts the redactions. The manifest also lists every box and its agents by name, and the windows
a ledger was written late or lost (`gaps`).

**What is not in it** (rule 1; `ORGANISATION_OMITS`, also in the manifest): conversations
(`transcripts/`), what people said through the doors (`messages.jsonl`), each turn's opening
words (`turns.jsonl`), pages an agent fetched, the tool results kept whole, and the text of a
memory entry — a `memory-audit` line keeps who changed which entry of whose agent and the
versions, without `before` and `after`. A per-box export (`--box`) still carries transcripts and
messages: it is the operator's, run on the server, for one box.

**What the manifest says, per file**: `lines`, `bytes`, `firstAt` and `lastAt` (the time of the
first and last line), `sha256`, and under `continuity` where the file sits in its ledger
(`first`, `last`), `before` and `head`. A file is one contiguous run of its ledger — from the
first line whose time falls in the window to the last that does, in the ledger's own order
(archives, the rotated generation, the live file) — so a line inside the run whose own time is
outside the window (a revocation written late, a standing grant re-stated by a compaction) stays
in rather than leaving a hole. The chain starts from `before`, the SHA-256 of the ledger's line
just before `first` (null when the run starts at the ledger's first line), and each line `l`
moves it to `SHA-256(previous + "\n" + l)`; `head` is where it ends. `lumenbox audit verify
<package>` (a `.tar.gz`, or the directory it unpacks to) checks every file's count, bytes,
digest and chain with nothing but the package, and fails naming the file when a line is missing,
added, changed or moved.

**What that proves, and what it does not.** It proves that each file holds lines `first..last` of
its ledger as the ledger stood when the export was made, in order, none left out of the middle,
none changed since. It does not prove that the ledger was never edited before the export: the
operator holds the disk (§6), and the package is not signed — a manifest rewritten together with
its files passes. Its weight over time comes from keeping packages off the machine: an export
whose run starts where an earlier one ended names, in `before`, the earlier's last line, so a
line removed from that stretch since the earlier export shows. Positions are the ledger's as it
stood: a record ledger's compaction, `usage`'s trimming and `network-events`' rotation renumber
lines, so two exports compare by position only across a stretch nothing compacted or rotated.

## 4. How an Admin uses it

| Use case | What the Admin does | What they rely on |
|---|---|---|
| **First day** | Bootstrap with the code and DingTalk (docs/109 step o); set the model key; sync the directory; activate the first department; publish the organisation's skills | Activation progress and estimate (INV-2220 PR 2) |
| **Somebody joins** | Their request appears; activate at a role; their box and agent are made and they are told | The request list; "not told" list |
| **Somebody leaves** | The directory sync ends their sign-in (or the Admin removes them); their box is kept; the Admin hands it to their successor or deletes it after a set time | Leaving rules (docs/109 §3); **a hand-over that respects §1 rule 1** (INV-2298) |
| **A tool for everyone** | Publish a required organisation skill; watch members agree and install; follow up with those who refused | Consent and box status (#868) |
| **Cost** | Set quotas and spend limits; read spend by department and person | Spend page, quotas |
| **Something went wrong** ("who opened X's desktop on Tuesday", "who made this person an Admin", "which agent read the payroll key") | Filter the audit by person, box, act and time; export the window | **An audit view** (not built: §5) and the export |
| **Compliance request** | Export a period, everything in it, with a manifest and digests | The export, extended to the whole organisation (§8) |
| **Suspected compromise** | Sign a person out everywhere; revoke their tokens; rotate a box's token; pause an agent; stop all | Sign-out, token revocation, box token rotation (INV-2204 part 4), stop |

## 5. The Admin's console

An organisation Admin opens `/admin` directly or from Settings → Organisation. It has its own
navigation and uses the current server sign-in. It shares the workspace brand, saved theme,
type, actions and [Settings layout](138-settings-workspace.md). Role changes, sign-out,
offboarding and transfers require confirmation in the affected row. Cancel or Escape
leaves the server unchanged. The first Admin starts at `/bootstrap`.

In **Delegation**, an Admin can give a member any combination of these duties.

| Duty | What the member can do | Limit |
|---|---|---|
| Quotas | Edit personal sandbox limits | No sandbox access |
| Audit | Read the timeline, on the same page as an Admin | No export, and not why a join request was declined |
| Database | Read storage status and counts | No credentials or migrations |
| Member sign-out | End another ordinary member's sessions | Excludes self and Admins, no change to membership |
| Directory sync | Refresh an already configured directory and apply the existing departure checks | No credentials, activation or approval of a held batch |
| Model selection | Choose a suggested model on the active saved preset | No provider, key, custom endpoint or host settings |

Each route checks the current signed-in member.
A delegate can open the assigned pages from the account menu or directly at `/admin`.
The member retains their driver role and box access. There are no default assignments.
A role change, sign-in replacement or removal clears the assignment. Grants and explicit
revocations record the previous and new duties as `people.delegate` and `people.undelegate`.
Only Admins can delegate, change membership, export audits or configure sign-in and model providers.

In the console, set the public address, register a Feishu or DingTalk app, and copy its
callback URL. Both credential fields blank keep existing credentials. An app without credentials
is a draft. Select the default model provider and model, then check the running model after saving.
Environment overrides can take precedence.

Each organisation setting has one home, and it is here: Settings holds only the Admin's own things
([docs/138 §5.1](138-settings-workspace.md)). **Organisation** holds the name phones show. **Sign-in and
directory** holds the public address, the sign-in app, the company directory and the phone QR code.
**Secrets and tokens** holds the organisation's credentials, service tokens and every token anybody
holds; revoking somebody else's asks first. **Skill drafts** holds the drafts from the sandboxes an
Admin may enter. **System** holds versions, usage, health, exceptions, and stopping and archiving work.

**Supervision → Everyone's approvals** shows, for each person and each Team sandbox, how many standing
approvals and website logins there are: numbers only, never what was approved or which site. An Admin
takes them back for one or for all of those shown. The confirmation names them, somebody who came
since is not reached, and each gets a line in the audit (`permissions.reset-others`,
`permissions.clear-others`). A sandbox that does not answer keeps its logins and is named.
Nobody's choice of when to be asked changes.

In **Sandbox quotas**, edit one
limit at a time. A personal override takes precedence over the lowest applicable department
limit, then the organisation default. Blank clears an override or removes the default limit.
Existing sandboxes survive a reduction. A conflicting edit requires a refresh. Search by
name or ID in Members and Sandbox quotas. In **Organisation database**, check the selected
backend and, after migration, its verified schema version and record counts. The counts are
stored records, not a count of active sessions or running sandboxes.
Requests is where people asking to join, held directory syncs and submissions waiting for a
review are answered. Onboarding activates people from the directory or, when invite codes are
turned on in Invitations & access, issues invitations. Members changes one role
at a time and can sign somebody out or remove them while retaining their computers. Handovers
uses the existing consent and clearing rules. Restore the retained sandbox after handing it
over. Refresh until the pending sign-in removal notice has gone and the sandbox is ready.
Audit shows the latest 100 rows.

### Organisation database on a single server

Use the installed CLI with the service account and the same AGENTBOX_HOME as the server.
Run `lumenbox org-db status` to check the selected backend. The legacy result means no
migration was selected. The JSON output contains no connection details. A failed database
check exits nonzero. Check the target home before making changes.

#### First installation

Before starting the server, use an empty, dedicated AGENTBOX_HOME. Run
`lumenbox org-db setup` in a terminal. Open the loopback URL it prints, select storage,
then type the selected mode into the launching terminal. On a remote host, forward the
printed port to the same local port over SSH. The wizard expires after ten minutes without
a choice. It accepts no credentials. After setup, check `lumenbox org-db validate` and
`lumenbox org-db status`, start the server, create the first administrator at `/bootstrap`,
then open `/admin`. For unattended installs,
choose exactly one command instead.

- `lumenbox org-db setup sqlite` keeps data in the home. No database container is required.
- `lumenbox org-db setup managed` requires local Docker with Compose and a host-native
  server. The optional last argument sets the loopback port (default 55432). Only this
  choice can pull the PostgreSQL 16 Alpine image and start a container. The separate Compose
  project uses the postgres profile, a persistent named volume and restart unless stopped.
  The application login owns its database without superuser or database creation rights.
  Keep the sibling directory formed by appending `.postgres` to the resolved home path
  private and persistent. It contains compose.yaml and the database-uri file.
  From that directory use `docker compose --profile postgres ps`, `stop` or `start`.
  Do not remove the volume. Back it up together with the home and sandbox volumes.
- `lumenbox org-db setup postgres /run/secrets/organisation-database-uri` uses a database
  provided by the operator. Use a dedicated empty database with schema creation rights.
  Store the URI in a restricted file outside the home at a stable path, including any TLS
  options required by the database operator. The server must see this path on each restart.
  This choice never invokes Docker.
- `lumenbox org-db setup mysql /run/secrets/mysql-uri` uses an existing MySQL 8 instance
  (8.0.19 or later in the 8.x series). Provision a dedicated empty database with InnoDB,
  16 KiB pages and a database-scoped login. Grant SELECT, INSERT, UPDATE, DELETE, CREATE,
  INDEX and REFERENCES during installation. The first four suffice for normal operation.
  The application never starts a MySQL service. MariaDB compatibility is unverified.

Put the MySQL URI in a restricted file outside the home. For example, use
`mysql://operator@db.example.invalid:3306/organisation` with the credentials supplied
by your secret manager. Percent-encode special characters in the username and password.
Remote connections use TLS with server identity verification. To use a private CA, append
`?ssl-ca=/run/secrets/mysql-ca.pem`. Loopback TCP defaults to a local connection without
TLS. For password authentication on MySQL 8, configure a verified TLS connection even on
loopback (the certificate must cover the host), or use a local socket. A cached login on plain
TCP can succeed and then fail after a database restart. The client refuses untrusted key retrieval.
If full authentication fails, correct the URI file and check `org-db status` before retrying.
For a local Unix socket use `mysql://operator@localhost/organisation?socketPath=/run/mysqld/mysqld.sock`.
Other URI options are rejected. Keep the URI file available at the same path on restart.

The wizard refuses an existing home, including a legacy roster or an incomplete database
selection. If setup fails, check status before retrying. For a managed deployment, inspect
the retained Compose project, port, database and logs. If its database is still empty and
the application login works, select it with the existing-instance command using its
database-uri file. Never initialise a second database to work around a failed connection.

#### Existing installation

For migration, stop all writers and back up the home and volumes. Use an empty organisation
home for a new installation. With an existing installation, use its current home and the
standard roster path. Choose one command before starting the server.

```sh
lumenbox org-db migrate sqlite
lumenbox org-db migrate postgres /run/secrets/organisation-database-uri
lumenbox org-db migrate mysql /run/secrets/mysql-uri
```

The external database commands expect a file containing the corresponding database URI. Mount
it outside the home, with access restricted to the server. Use a dedicated empty database per
installation. The importer needs schema creation rights. It reads back the imported records
before selecting the destination. Legacy installations keep their files until migrated.
A SQLite installation can migrate to an empty PostgreSQL or MySQL database.
Keep the original home and its selection files together for rollback before accepting new
writes. After new writes, reconcile them first. Never remove the database selection files to
switch modes.

If initial selection stops after writing `organisation-db.required` but before installing
`organisation-db.json`, keep writers stopped. Repeat `org-db migrate` with the original
backend and URI file path. For managed PostgreSQL use `migrate postgres` with the retained
database-uri file. The command checks the pending configuration, installation identity and
schema before finishing the rename. It does not import the files again. If the pending
configuration is missing or ambiguous, keep the directory intact and recover from a verified
backup. After recovery run `org-db validate` and check the counts with `org-db status`.

### Member relations

Schema 3 stores ordered sign-in bindings and delegated duties in separate tables keyed by
member ID. Each sign-in is unique. Directory departments and membership indexes are scoped
by channel, incarnation and tenant. A directory listing alone grants no access. The complete
vendor snapshot remains available for sync and eligibility checks. Roster writes record
joins, changes of role, identity and duty, and removals in the same transaction. Backfilled
members receive a baseline event. Existing audit ledgers retain actor and action details.

Installing a release, signing in, editing members and restarting the server leave existing
storage and schema versions unchanged. Versions 1 and 2 retain their document representation.
The operator explicitly selects a new database with `org-db migrate` or upgrades an existing
one with `org-db upgrade`. Both actions target version 9. A duplicate sign-in blocks
the upgrade. Resolve it in the original roster, then retry. No automatic identity merge occurs.

### Shared storage and personal installations

The same storage code handles the roster, session revocations, usage, policy, audit and
catalog records across editions. Existing homes keep their original storage on startup.
To adopt the same SQLite schema on an existing personal desktop, close the app and all
writers, take a complete home backup and run `lumenbox org-db migrate personal-sqlite`
against that home. Check `org-db validate` and `org-db status` before reopening the app.
This command requires an existing single-machine roster with its one Owner. It preserves
that identity and edition. It cannot move a personal home to an external database.
The `org-db` command name and database filenames are shared across editions.

Once adopted, use a compatible application version. Files left over from before adoption
stop receiving updates. To roll back, restore the complete pre-adoption backup after
reconciling any newer writes. Never remove selection files to force a fallback.

### Organisation control data

The standard home paths below are logical ledger names once adopted. The active database
is authoritative even for an empty ledger. Custom paths outside the home remain files.

| Schema | Added data |
| --- | --- |
| 4 | Usage, historical aggregates, budget changes and reservations. The usage cursor follows the original call sequence. |
| 5 | Sign-in failures, desktop sessions, policy decisions, routine grants and vault audit metadata. |
| 6 | Skill releases and setup, knowledge events, connector records and shared catalog settings. |
| 7 | Agent configuration versions, memory audit records and network events. |
| 8 | Time index for usage reports and budget checks. The original usage records stay intact. |
| 9 | Channel identities and routing, model preferences and budgets, and sandbox quotas by default, department and person. |

Live usage sequence numbers must be positive and strictly increasing. Gaps are allowed.
Negative token counters block adoption. For existing databases the v8 upgrade checks the
live cursor and normalises the time index. Unreadable dates still count towards budgets.

Version 9 uses the same settings store for an explicitly migrated personal SQLite home
and for organisations on SQLite, PostgreSQL or MySQL. Before adoption, consolidate any
external `AGENTBOX_CONFIG` into the home's standard `config.json` and remove the override.
After adoption, edit managed fields through the app or Admin. Old values in that file and
`channels.json` no longer apply, even if all corresponding database rows are removed.
Keep local settings, environment variables, endpoint URLs and custom model credentials
with the home. Protect the complete backup, including any `config.json.pending` file
needed to finish an interrupted save. Upgrading the app alone does not select a database.

A database upgrade imports only the newly adopted data. The importer compares the
ordered payloads and archive flags before commit. Archived decisions remain available
for export and are excluded from live permission replay. Malformed records block import.
Repair the source on a copy and verify the repair before retrying. Keep the original backup.
The Admin storage view reports row counts including archives. Database ledgers retain
history without file rotation or automatic expiry. Plan disk capacity accordingly.

Back up the complete home and volumes even with an external database. Skill files, vault
contents, local settings, historical usage detail files, conversations and task execution
logs remain outside these tables. Deploy one active server per home. The database operator
manages replication and failover. A database replica cannot replace the home backup.

### Schema changes on an existing database

`lumenbox org-db plan` reports the current version, latest supported version and pending
changes. `lumenbox org-db validate` checks the selected installation, expected table and
index names, column order and migration history. Both fail on an unknown version. A valid
database may still have pending upgrades. These commands do not apply database migrations.
The CLI still opens the installation home using the normal home format rules.

For an upgrade, stop writers and take a coordinated backup of the home and volumes. Run
`lumenbox org-db upgrade` with permission to create schema objects, then validate again
and check that pending is empty. Restart the service using its runtime credentials.
Version 1 remains supported. Its first upgrade registers the baseline in
`org_schema_migrations`. Released SQL is append-only. Each entry records a checksum
covering the dialects defined at release time, its application time, duration and application version.
The SQLite and PostgreSQL checksums for versions 1–3 remain unchanged. MySQL starts at
version 3 with a separately pinned schema. MySQL commits DDL implicitly, so installation
creates the tables before starting the transaction for imported data and migration history.
If that transaction fails, the selected home remains on its original backend. Inspect the
partial target and use a fresh empty database to retry. Never reuse a partially built migration target.
Long IDs that exceed index bounds fail the import without truncation. MySQL uses case-sensitive
keys. There is no in-place MySQL upgrade from v1 or v2.

On an existing MySQL v3 installation, an offline upgrade records preparation before
creating new tables. A failed import rolls back the data and version together. After
repairing the cause, retry the upgrade on that installation. Only empty staged tables
with the expected columns are accepted. Keep writers stopped until validation passes.

For SQLite and PostgreSQL, the upgrade holds the home and roster locks and applies all pending changes in one
transaction. After interruption, run plan again before deciding whether to retry.
A second upgrade does nothing when current. Restore the complete pre-upgrade backup
to return to an older application that cannot read the new version. Account for writes
since the backup first. Never edit schema markers by hand.

Use `/readyz` for readiness only. It checks the selected database's schema and installation
identity and returns HTTP 503 on failure. The server never switches backends on an outage.
After a dropped PostgreSQL or MySQL session, a subsequent request can reconnect using the current
URI file. The installation and schema version must match the running process. If the version
changed, verify the intended target and restart the server. Retries are spaced from 250 ms up to 5 seconds. Use a direct PostgreSQL connection
or session pooling. The host does not replay a failed write or resume a transaction on a new
connection. If a commit response was lost, check ownership, membership and the audit record
before trying the action again. For a worker timeout or persistent outage, verify the target
database and connectivity before restarting the host.

The database owns the roster, directory, session epochs, activations, administration and token
ledgers, personal box records and automatic provisioning outcomes. Versions 4–7 also own
the control records listed above. The host still needs its
persistent home, including identities for the installation, credentials, settings, agent files,
other ledgers and local operation locks. Run one server. A home backup carries a SQLite copy of
the managed tables so that an isolated restore cannot write to the original external database.
Restore the other files and volumes at their original paths and verify ownership and revoked
access before allowing sign-ins. A live home backup cannot guarantee one point in time across
the database and volumes. Stop writers for a coordinated restore point.

#### PostgreSQL and MySQL recovery rehearsal

1. Stop writers for a coordinated backup. Record the application version, the time of
   the last accepted write, `lumenbox org-db status` counts and `lumenbox org-db validate`.
   Run `lumenbox backup /path/to/private-backups` and record the exact directory printed.
   Capture sandbox volumes separately. Protect both copies like the original installation.
2. Copy the contents of that dated directory into a fresh, private recovery home. Leave
   the original snapshot intact. Use an isolated host without access to the original
   database, live messaging, Docker endpoints or scheduled integrations. Point
   `AGENTBOX_HOME` at the recovered copy for all commands. Keep Server stopped.
3. Run `lumenbox org-db validate` and `lumenbox org-db status`. Expect SQLite with the
   recorded schema and counts. Stop on a mismatch. Do not run setup or remove selection
   files. A database outage by itself does not authorise a switch to a backup.
4. To recover onto PostgreSQL, supply a new empty database and run
   `lumenbox org-db migrate postgres /run/secrets/recovery-uri` on the copy. Repeat both
   checks in fresh processes. For MySQL use `lumenbox org-db migrate mysql /run/secrets/recovery-uri`
   instead. Expect the chosen backend and the same counts. If migration fails,
   verify the active selection before retrying and inspect the destination separately.
5. Before cutover, reconcile writes since the snapshot, restore matching volumes, check
   audit history, delegated duties, denied access for former members and sandbox ownership.
   Keep the old writer fenced. Admit traffic only after readiness and sign-in checks pass
   on the chosen instance. Record elapsed recovery time and any unrecoverable interval.

### Related settings

| Pane | Answers | State |
|---|---|---|
| **People** | Who is in, at which role; who asked; who left; whose box is ready, failed or waiting; who has not been told | Built across Team → People and the directory block |
| **Boxes** | Every box: owner, state, image, quota, sync of organisation skills; stop, keep, delete, hand over | Built; hand-over to be made safe (INV-2298) |
| **Organisation** | Channels, model and keys, quotas, spend limits | Built across Model, Channels and Team |
| **What everyone has** | Organisation skills (with consent status) and organisation knowledge | Built in Team and Memory |
| **Audit** | One time-ordered view of audit acts across ledgers: filter by person (as actor or subject), box, kind of act and time; each line says who, what, to whom, when, from where; export the filtered window | Built: the timeline (§3.2, INV-2315) and the export (§3.1, INV-2314) |
| **Security** (new) | Sign-ins failed and limited, sessions per person with "sign out", side-door tokens with "revoke", box tokens with "rotate", the exposure level and what it requires | Partly built in pieces |

Two design rules: an audit line never shows a value a reader could not see otherwise (a secret's
name, never its value; a box's name, never what is in it), and an Admin cannot hide or edit an
audit line from the page.

## 6. The operator

Whoever runs the server holds `AGENTBOX_HOME` and can read everything in it and in the boxes'
volumes. The software does not pretend otherwise. What it does: secrets in the vault and the
control plane's tokens are encrypted with a key kept apart from the data where the deployment
allows (docs/10 S-6); the audit records are append-only files the page cannot change; the export
carries a manifest with evidence digests so a later copy can be checked. An organisation that
needs the operator watched runs the server under its own controls and ships the ledgers off the
machine — the export is the way out.

### Organisation spend alerts and routine help

An organisation runs continuously by default. On an organisation server the
daily and per-wake spend lines and a Goal's budget notify admins, once per line
per window, while the work continues. Usage and reservations are still counted.
How long work runs is decided by progress, not by counts (INV-3002). An
organisation agent's turn is not cut at its call count. Past the round limit it
continues in fresh turns with no cap on how many. Once a run goes past what a
personal install allows, admins are told once a day; the count of fresh turns is
in the conversation. A Goal goes past its count of continuations and its active time, and
admins are told once a day. Work stops when it is stuck: the same single call
four rounds running with the plan and todos unchanged; a turn that used every
round without varying its calls or moving its plan; three fresh turns in a row
that made only calls already made, got back only results already seen and left
the plan and todos as they were (a todo list left alone never stops work on its
own); or, for a Goal, its stall,
spin and repeat checks. Each of these says why in the conversation and as a
stuck event. A failing routine is not paused unless an Admin set the failures-before-pause
number; it backs off up to an hour between scheduled windows and is said once
per failure window and once when it runs well again (INV-3003). Routines are not held when nobody writes to the box; only a
routine whose file says `when_idle: pause` is. Personal installations keep
their stopping lines.

What still stops work on an organisation: a person's stop or pause, approvals
and policy gates, an agent found stuck repeating itself or looping, provider
limits, and the emergency token ceiling. An Admin sets the ceiling in Settings →
Team → each agent's ceilings, for the whole installation and for each agent, in
tokens over the rolling window. Each change is written to the administration
ledger as `spend.ceiling`. The host can also set it in its environment
(`AGENTBOX_BUDGET_TOKENS`, `AGENTBOX_AGENT_BUDGET_TOKENS`,
`AGENTBOX_PRINCIPAL_BUDGET_TOKENS`); of two lines set, the lower applies. It is
off unless one is set. When it is reached, model calls are refused and the
admins are told once per window.

An Admin can put one agent back on stopping lines, as a personal install has, in
Settings → Team → each agent's ceilings ("Stop at its lines"). The choice is
written to the administration ledger as `spend.operating`. `lumenbox doctor`
prints which lines alert, which stop, the ceiling and the agents on stopping
lines.

An Admin can give the organisation an HTTPS address for what needs a person (Settings → Team, or
`AGENTBOX_ROUTINE_HELP_WEBHOOK` at start). The host posts a signed, versioned event when a routine
run ends blocked, failed, unreported or needing a person, an approval waits past fifteen minutes,
an agent is stuck, a chat cannot be reached or a spend alert is raised, and again when it clears.
It is one more channel of the exception list and the outbox, with their dedupe, receipts and
retries; the payload, the headers and how to check the signature are in
[docs/127](127-help-webhooks.md). Acknowledging an event grants no permission and leaves the
request in Needs you until it is dealt with.

## 7. What must hold

- Every audit act in §3's sense writes its line before it takes effect; a failure to write
  refuses a grant (`admin-ledger-failed`). A credential's mint is a grant: its `tokens.jsonl`
  line first, and no token, device, pairing code or node credential when it cannot be written.
  A revocation, and a credential's rotation, is never refused for its line: it takes effect, and
  its line is written late or its loss is counted (§3).
- No audit line holds a credential, a secret's value, or the content of a box.
- The export can be produced for the whole organisation for a time window, and a reader can tell
  from its manifest that nothing was removed from the middle of a ledger (§3.1, `audit verify`) —
  as the ledger stood when it was exported; not that the operator never edited it.
- §2.2's refusals each have a test that an Admin is refused.
- A secret granted to `box:<id>` keeps that grant: nothing on an organisation turns it into `*`
  (INV-2808). The one-time move of own-box grants to `*` (`src/host/vault-box-grants.ts`) runs
  only on a personal installation, at start, for that installation's own box, never for a
  connector's key, and records what it moved in `vault-migrations.jsonl` beside the vault; a
  page read writes nothing. The signed-out operator of an organisation has no personal scope in
  the Secure Store: a "Personal" save from it is refused rather than granted to everyone.

## 8. Gaps and the order to close them

| # | Gap | Item |
|---|---|---|
| 1 | An Admin can read a member's agent's memory by promoting it; receipts and the team-memory review are not filtered by box | INV-2297 (bug) |
| 2 | ~~An Admin can transfer a personal box to themselves; personal-box acts record nothing~~ | Closed by INV-2298 |
| 3 | ~~Admin acts other than activations and organisation skills were log only~~ | Closed by INV-2313: every Admin route that changes state is in `ADMIN_ROUTES` |
| 4 | ~~`activations`, `org-skills`, `memory-audit` and the administration ledger not in the export; `network-events.1` not read~~ | Closed by INV-2313 |
| 5 | ~~The export is per box, CLI only, with no role~~ | Closed by INV-2314: the organisation's package, Admin-only, from Settings → Audit and `audit export --all` (§3.1) |
| 6 | ~~No audit view; five ledgers shown nowhere~~ | Closed by INV-2315: Settings → Audit's timeline (§3.2) |
| 7 | Retention not configurable; no off-machine shipping | Later |
| 8 | The rest of R8 (tokens minted and revoked, API decisions) and box token rotation | INV-2204 part 4, in progress |

Items 3–6 are proposed as work once this document is agreed.
