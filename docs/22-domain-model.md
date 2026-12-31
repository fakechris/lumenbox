<!-- doc: 22-domain-model
     title: The domain model: people, doors, workers, rooms
     family: spec
     status: current
     domain: identity-and-authority
     updated: 2026-12-22
-->
# The domain model: people, doors, workers, rooms

> [Box authority](130-box-authority.md) takes precedence for permissions inside and
> across Boxes. Verify implementation separately for the version in use.

Status: **draft, fifth version.** v1 lost its invariant to a set nobody can
enumerate; v2 put authority on the door binding and was rejected for it; v3 said
the right three sentences (doors route, boxes authorize, workers are uniform) and
then contradicted the first one in its own entity table; v4 applied both v3
reviews and survived conceptually — its review found no fault with the model,
only with the specification: incarnations missing from durable chat references,
bind not linearized against namespace changes, the grant-migration inventory
incomplete, and a build order whose items 1–4 required a box id item 5 was
postponing. v5 was those four fixes; its review confirmed the ordering fix and
found five implementation-level leaks (delivery recovery, identity-link
migration timing, PolicyGate approvals, door-scoped document credentials,
caller-less initiators), all absorbed here as the **sixth version**. The review
history is the argument for every decision below; this file states the results.

## 0. The principles

There are exactly **two gates**, and no third layer:

> **The outer gate is the installation's.** May this identity drive this system at
> all; may it administer it. This is today's `Principal.role` and allow-list, and
> it stays — it answers "are you one of us", not "what may you reach".
>
> **The inner gate is the box's.** A box is *the* unit of authority: what its
> holder may reach is what everything inside it may reach. Nothing between the two
> gates — not a channel, not an agent — carries a permission set of its own.
>
> **Workers are uniform inside a box.** Two agents in one box may differ in
> prompt, model, and division of labour; they may never differ in what they are
> *allowed* to reach. What must be uniform is **confidentiality**: an agent that
> can reach a secret its colleague cannot is a modelling error. Withholding a tool
> to shape labour is allowed — and the moment a withheld tool is the only thing
> between an agent and a secret, the secret is in the wrong box.

And one rule about holders, which dissolves a question that misled three versions:

> **A box's authority belongs to a set of users — and "private"/"shared" are
> descriptions of that set's size, not types.** One member: the box is that
> person's, exclusively. Every principal: shared with everyone. A subset — a
> department, a team: shared with exactly that subset. One concept, three
> cardinalities, one admission check. "公司飞书" was never an entity: the only
> question any new door raises is whether its people get the *same* authority as
> an existing box or an *isolated* one — same → a second door on that box;
> isolated → by definition, another box with a different member set. No
> enterprise/personal distinction exists to encode **at the box**.

The distinction lives one level up, at the installation (docs/95, 2026-11-06). A **personal
installation** is its Owner's alone and never adds a second person; an **organisation
installation** is a server with Admins, drivers and viewers. Neither becomes the other. Each has
its own two gates, and everything in this document applies inside one installation.

## 1. The entities

| Entity | Holds | Against today's tree (`3e8c8b8`) |
| --- | --- | --- |
| **Principal** (person) | `{id, name, role, identities[]}` | Exists. `role` is the outer gate only. |
| **Identity** (address) | `<channelId>:<vendor subject>`, and on the Principal side the link carries the channel **incarnation** it was bound under | Exists as plain strings; the incarnation on the link is new — see §4. |
| **Channel** (door) | `{id, name, type, credentials, incarnation, boxId, defaultAgent}` | Does not exist — one hardcoded singleton per type. |
| **Box** (room) | `{id, name, members}` where members is `everyone` \| a set of Principal ids | Partially exists as `config.boxes[name] = {access, group?}` keyed by reusable name; `access` becomes a *derived* description of `members` (one → private, all → shared), not a stored class. Note: `access: "private"` today is a label with no mechanism (`PRIVATE_IS_ENFORCED === false`); a box marked private **runs as shared** until docs/18 steps 4–8 land. |
| **Agent** (worker) | name, description, `displayIndex`, `boxId`, provider/model, tools-as-labour | Exists minus `boxId`. §3 lists what the uniformity principle retires. |

```
Principal ─1..n─ Identity ─minted by─ Channel ─routes into─▶ Box ◀─houses─ Agent
   outer gate                          (door:                (room: the inner
   (role)                              no authority)          gate, the ONE
                                                              authority point)
```

`defaultAgent` must name an agent whose `boxId` is the channel's `boxId` — a door
pointing at another room's worker is a schema error, not a runtime surprise.

A Principal belongs to one installation's roster. A person who is an Owner at home and a driver
in an organisation is two Principals with nothing linking them (docs/95 §4). A box, too, belongs to
one installation, whatever machine it runs on (docs/96 §2).

## 1a. Owner and Admin: an installation-mode field, not a role (INV-1685, INV-1689)

The desktop app on one computer has one person, the **Owner** (机主); an organisation
installation has **Admins** (管理员). The words are the glossary's (docs/glossary.md, decision 4).
`single-machine` is the personal installation of docs/95, and it stays one: it never adds a
second person and never converts.

- **Decision: a mode field.** The roster file (`principals.json`) carries
  `installation: { mode: "single-machine" | "organisation", ownerId, createdAt, conversion? }`.
  The Owner's `role` is `admin`, so every permission check (`roleAtLeast`, `soleAdmin`,
  `adminRecipients`, `principalFor`) is unchanged. A fourth role `owner` was rejected: Owner and
  Admin may do the same things, so a role would have meant editing every `role === "admin"` site
  in the access-control path, and a person left holding `owner` after a second person joined is
  exactly the "Owner beside an Admin" state this must make impossible. One field per
  installation makes "Owner or Admin, never both" a property of the data. Legacy
  permission checks retain the pre-INV-1685 rules until ownership is resolved. The desktop
  reports an unresolved edition when it cannot safely migrate and has no positive evidence
  of organisation setup. Missing metadata alone establishes no edition.
- **Who creates the Owner (INV-1685, INV-3985).** Only the personal desktop launch
  (`--desktop`) creates a local Owner. It writes the edition, Owner and closed bootstrap
  together under the roster lock. A server keeps its first-admin setup. Recorded editions
  take precedence, including organisations with no remaining members.
- **Upgrading a pre-edition desktop (INV-3985, INV-3246).** A channel connection, a roster
  count and an empty ledger establish no organisation. Respect an explicit organisation
  deployment or evidence of its operations, including a redeemed first-admin setup,
  organisation database selection, new-member invitations, node enrolment, directory
  sync or activation, or a guest service. Leave a pending ownership decision intact.
  A desktop holding only legacy sender records can establish its own local Owner.
  Each record must carry just its own channel address on the matching incarnation, without
  independent membership, administrative authority or links to another identity. Keep
  these addresses as inactive contacts. They gain no login, alias, credentials, box
  access or standing consent. Authorise a contact or link a sign-in separately.
  Existing member records that cannot be reduced safely retain the prior access rules
  and ownership review. Incomplete reads do not authorise a partial rewrite. A restart
  retries after repair. Never import an old allow list to grant access.
- A channel grant names the connection, incarnation and sender. It permits plain messages
  to that connection’s configured default in its shared box. It does not enter member
  command handling, accept approvals or authorize another agent. A current member link
  takes precedence and consumes the grant. Removing the link does not restore the grant.
- **The unsigned operator is the Owner.** With nobody signed in, the desktop acts as the one
  admin (`soleAdmin`, INV-1681), which on a single-machine installation is the Owner
  (`local:owner`): MCP tokens and the watchdog's token are issued to them with no person named.
- **A personal installation never takes a second person (INV-1689, docs/95 §2).** There is no
  conversion: a personal installation is never turned into an organisation, which is its own
  installation. While the mode is `single-machine`, a roster save that holds anyone but the Owner, or drops or
  demotes the Owner, is refused (`guardRoster`), and so are the acts that admit a new person
  before any save — an invite code for a new person, letting a knock in, a directory sync
  (`requireOrganisation`). The web answers 409 with `needs: "organisation"`, the sentence
  `ui.installation.personal-only` in the reader's language ("This is your personal
  installation; it has only you. To work with others, join or create an organisation.") and
  `manual`, the channels page of the manual; the page shows the same. An old channel allow
  list is not imported into a personal roster. A code linking the Owner's own phone is not a
  second person and still works.
- **Installations converted before INV-1689** carry `conversion: { at, by, ownerId }` from the
  INV-1685 route that is gone. They are organisations and stay so, unchanged; the start says it
  in one `upgrade:` line. An emptied organisation roster never grows an Owner back.
- **One person, many doors (INV-1698).** A Feishu app issues each person an open_id of its own,
  so one human is a different subject in every app (docs/48 §"The gap"); DingTalk and each browser
  sign-in are more. On a personal installation every invite code is the Owner's own
  (`principalId: local:owner`): redeemed by `bind CODE` from any door or by a browser sign-in, it
  links that identity to the Owner, stamped with the door's incarnation (§4), and adds nobody
  (`src/host/invite-redeem.ts`, the one redemption both surfaces use). A code made for an id nobody
  holds any more is refused, not read as a new person.
- **"These are all me": folding an older roster into the Owner (INV-1698, `src/host/self-merge.ts`).**
  A desktop roster with no `installation` field and 1 to 12 people is offered a merge in
  Settings → Team → People. The preview decides nothing: it lists each person's identities with
  their door and when each last wrote (`messages.jsonl`) or spent (`usage.jsonl`), the facts that
  bear on it (several people with one name; several people through one door, which gives one
  person one id unless its app was replaced), and what would change, counted by a dry run of the
  merge itself. Only the person's explicit yes, carrying the preview's digest of the roster, writes
  the journal `principal-merge.json`; a roster that changed since the preview is refused. The merge
  runs at the next start, before any store is opened: one mapping, every old id → `local:owner`,
  applied to the MCP tokens, the watchdog's install record, task authorship (`requester`,
  `reviewerId`, `by`, `pausedBy`), spend (`usage.jsonl`), memory provenance (`about`), notes about
  the person (`people.jsonl`), box members, personal boxes, vault grants (`principal:<id>`),
  rules that name a person, personal-box quotas, session epochs (a signed-out browser stays
  signed out) and the turn and inbox ledgers. Each file is replaced atomically, the roster last
  (`installation: { mode: "single-machine", ownerId, merged: { at, from } }`); a crash part-way is
  resumed at the following start. The Owner keeps every identity link and every old id as an
  `alias`, which `Principals.byId` reads and `resolve` never does: an alias finds who a stored
  record meant, and never admits an inbound identity. Kept as written, by decision: the message,
  ingress, receipt, audit, policy and config-history logs and transcripts, which record what
  happened as it happened. The journal stays as the migration table and the audit record.
- **The signed-out operator's record is the Owner's (INV-1705).** Notes about the person
  (`people.jsonl`, INV-1653) written with nobody signed in were keyed `me`; the same person speaking
  from Feishu writes as `local:owner`, so one person had two records and each turn read one. On a
  personal installation the signed-out key is the Owner (`operatorKey`, `src/host/person.ts`); an
  organisation keeps `me`. The merge's mapping carries `me` → `local:owner` for these notes, and
  every start on a personal installation runs the same rewrite with that one entry
  (`adoptOperatorNotes`, after the roster is open), which moves what an Owner made before this
  wrote under `me`, says so in one `upgrade:` line, and finds nothing the next time.
- **A side-door goal keeps its conversation across the merge (INV-1705).** A goal started through
  MCP is named from the caller and the call's key (`mcp-<hash(principal, key)>`); after a merge the
  token's person is the Owner and the hash would change. `goal_start` looks for a goal under the
  caller's id, then under each alias (`Principals.byId(...).aliases`) in turn, and uses the one it
  finds — its conversation and its operation id — so a retried key is the same goal in the same
  conversation, with its context. A new key is named from the Owner.
- **"These are not all me": a desktop that holds several people (INV-1706, docs/96 §8 Q1).** The
  same preview's other answer writes `installation: { mode: "organisation", declined: { at, by } }`
  and nothing else: no person, store or permission changes, and the merge is no longer offered.
  Several real people are decided only from what a person said, never guessed: the desktop app,
  a roster whose `installation` field says organisation (that answer, a conversion before
  INV-1689, or written by hand), and more than one person on it (`holdsSeveralPeople`,
  `src/host/installation.ts`). Settings → Team → People then shows one line: several people use
  this computer's installation; to work together, use an organisation installation, with the
  manual and docs/95. There is no migration and no restriction.

## 2. Doors route; boxes authorize

Arriving through a door bound to box B makes B *reachable*; it grants nothing.
Authority is **one check at every admission point**, against B's own record:

> outer gate passed ∧ `principal ∈ B.members`

(`everyone` admits any principal the outer gate passed.) The same resolver serves
doors, the web and the VNC upgrade — docs/18 §5's "one session resolver", given
its data. A private box, a department box and the common box run the same check
on differently sized sets; there are no per-cardinality mechanisms to diverge.

Cardinality notes, where today's reality bites:

- **One member.** Bind on such a box may only link a new identity to that member
  — it must never mint a new Principal. The measured near-miss: on 2026-08-29 an
  enterprise switch produced a fresh DingTalk identity for a person who was
  already the linked driver; a one-click approval that pushes a new driver row
  instead of linking would leave the owner locked out of their own box forever.
- **`everyone`.** Today's box, named honestly.
- **An enumerated subset** (a department, a team). **Not deliverable in build
  items 1–4**: today knock/bind writes an installation-wide driver, so until
  bind can write box membership, an enumerated set degrades to `everyone` and
  must say so. This is the standing gap both v3 reviews found (a door rebound to
  a box handed out installation-wide keys); it is why 5–6 are blocked, and it is
  recorded here rather than papered over.

**Caller-less work.** Schedules, restart recovery and audit runs arrive at the
box with no admitted principal, so the membership check as written has nobody to
check — failing open would let a removed member's automation keep running,
failing closed would break every schedule. The rule: such work is **created by an
admitted principal and admitted later as the box's own** — its durable record
carries `boxId` plus the creating principal, and at fire/recovery time it is
revalidated: creator still `∈ members` → runs with the box's authority; creator
gone → a reported dead letter, never a silent run and never a silent drop. The
admission acceptance matrix (§7 item 6) includes these initiators, not only the
interactive surfaces.

**Routing.** Who a message reaches is decided from who wrote it, in one place
(`src/host/chat-route.ts`, INV-2221, docs/109 §4). A message that names nobody: in a
direct message, the writer's home agent; else, unless their own box is still starting
(they are told so), the door's `defaultAgent` when they may enter its box; else the one
agent they may reach, when there is exactly one. In a group chat, the door's
`defaultAgent`. With none of these nobody answers and the chat is told — a group once —
never `registry.list()[0]`; the exception is a single-machine installation, where one
person holds every agent and the first one answers as it always did. `@Name` and the
roster verb resolve among the agents in boxes the speaker may enter, a box that is
theirs alone first: what a door shows a person and what it routes for them is one list.
A name that exists only in a box the speaker may not enter is answered exactly as a name
that does not exist. The door's `boxId` narrows the roster verb and is not read for
routing.

**What a second door delivers, said plainly**: a second door on today's box is
*the same authority through another entrance* — same workers, same roster; either
door reaches every agent in the box. That is not a limitation but the definition
of "same box". A door whose people need isolated authority needs its own box, and
build items 1–4 cannot produce one; see §7.

**Guests (INV-1708, docs/97).** A sender who is on no roster is a guest. A guest is admitted to
no box. An organisation's agent that an Admin set to answer guests runs a **guest turn** for an
addressed group message from one: a turn on the host with no box client, no registry, no memory
and no gate, whose tools are an allow-list of two read-only tools over the knowledge the
organisation marked public to guests. A personal installation answers no guest, and has no
setting that would. The tools and the data a guest must not reach are absent from the turn, not
refused in it.

## 2a. A task's mandate: who may have it done, and under what (INV-1457)

The policy answers "may this tool call run"; it never answered "may this work go on".
A task recorded who asked for it, and every later wake — a `/continue`, a `/recover`, a
goal continuation — took that record as authority. Now a task carries a **mandate**:

| Field | Holds |
| --- | --- |
| `by` | The person whose authority this is: the requester's roster id, written when the task was made. It is read by that id only, never as a sign-in (INV-3420, docs/05 §2.2g). |
| `strength` | `explicit`, a person's own request; `inferred`, work an agent proposed. It decides nothing in the host; a reader of the task's record is told it. |
| `stale` | Set when a wake found the mandate no longer holds: the person can no longer command work here. |
| `withdrawn` | Set by a person's stop. Final. |

Rules the store keeps (`src/host/tasks.ts`, `src/host/mandate.ts`):

- **Granted once, with the request.** The mandate is not edited; a wider scope is a new task.
- **Checked before every wake.** `/continue tN` and `/recover tN` from a chat, and a goal
  continuation, call `revalidate` first. A failed check cancels nothing that runs: it marks
  the task stale, writes a `mandate-stale` row to `policy.jsonl`, and the task appears under
  *what needs me* for the person whose word it was.
- **One thing makes it stale: its person can no longer command work.** Nobody's reply restores
  that; when the role is given back, the next wake finds the mandate holding and clears the mark.
- **The operator's rules are not part of the mandate (INV-3431).** The gate applies the rules
  as they are now to each action a turn takes, whatever they were when the work was asked for:

  | What changed | What happens to the work |
  | --- | --- |
  | A rule that has nothing to do with it | It goes on. |
  | A new rule forbids something it does | That action is refused when it is tried, under the rules as they are. |
  | A new rule asks for approval | That action asks when it is tried. |
  | A rule was relaxed | The work still keeps to what was asked of it. |
  | The requester lost the role | It no longer goes on in their name. |
  | A person stopped it | It stops, and nothing resumes it. |

  A record from an earlier build that kept the rule set (`rulesHash`), or was marked stale
  because the rules changed, is read as holding.
- **A stop withdraws it.** `停` on a running task drops the task and withdraws its mandate; no
  later message on the thread wakes it, `/recover` refuses it. New work there is a new task.
- **Older tasks** have no mandate on file; they are read as the requester's explicit word and
  checked the same way, and the first check writes the mandate.

## 2b. A task's stage: whom it waits for, by one table (INV-1464)

The board has statuses; the attention page had seven kinds of item, each produced by its own
rule. Neither answered the question a person arrives with — *does this need me now?* — with a
definition they could check. `src/host/task-stage.ts` is that definition, read from the top,
first match wins, every live task on exactly one row; `/api/attention` returns `stages` for
every live task and the page counts the `person/*` rows above the agents list ("需要你 · N"),
which takes no space when it is zero.

| Stage | Holds when | A person must |
| --- | --- | --- |
| `ended` | status done or dropped | nothing |
| `person/delivery` | a message for the task's chat is undeliverable after its retries (outbox) | check the door |
| `person/answer` | a question is pending in its conversation, the board asks with options, or its mandate is stale | answer |
| `person/review` | status review | accept or send back |
| `person/blocked` | status blocked with no options to choose from | unblock |
| `working/queued` | status open: nobody has started it | nothing yet |
| `working` | status doing and something of it runs now: the assignee's turn, or a command it let go of | nothing |
| `idle` | status doing and nothing runs: it waits for a message, a job's end, a wake | nothing |

Derived every time from the task record and three reads of the world (`undelivered`,
`questionPending`, `active`); never stored. `src/host/task-stage.test.ts` checks every row with
a fixture and that every status × world combination lands on exactly one labelled row.

## 3. What uniformity retires, and where the holes still are

- **Per-agent `visibility`** ("who may drive this agent") — retired, and as of
  2026-09-15 retired *in the code* (INV-540). This **overrides docs/09 §3.2**,
  which kept it as accident-guard and attribution; that section is superseded,
  not silently reinterpreted. `ownerUserId` survives only as attribution (whose
  creation is this), never as a gate. `refusalToDrive` no longer takes an agent;
  what separates two people is a box's `members` (INV-538, `mayEnterBox`), asked
  by the same callers immediately after the role check, and the memory listing
  filters by the same rule. The live violation this paragraph used to record —
  two Principals in one box getting different drive decisions — is gone, with
  `auth.test.ts` pinning that two drivers get the same answer about the same
  work.
- **Per-agent scope/secret grants** — retired, and as of 2026-09-15 retired in the
  code (INV-539). `RunOnHost` and `fill_secret` authorize a secret only through the
  box's bundles (`bundles.ts`, INV-420); the calling agent's `scopeId` is not
  consulted, so there is no argument through which two agents in one box could
  differ. Fail-closed on purpose: an installation whose grants are still scopes
  gets a refusal and `agentbox bundle migrate`, rather than one agent quietly
  holding what its neighbour cannot.
- **A secret a person gives one agent on its card** (AskSecret, INV-2496) is the one grant an
  agent holds by itself: `agent:<id>`, because the person answered that agent's request, and an
  `agent:` grant is still read by the vault (`grantCovers`). It reaches commands on the person's
  computer (`RunOnHost`, `local_run`) and, only when the person chose *also commands in its
  sandbox* on the card, that agent's sandbox commands that name it (`Grant.sandbox`; a box's
  bundles and scopes never open the sandbox). The vault supplies the raw value through the
  command's environment or stdin. Other processes in this Box may read it. A program can
  retain copies after it exits and transmit them if the network permits. Masking recognized
  values in output cannot guarantee secrecy. Revoking a grant stops new retrieval through
  that grant. It cannot invalidate copies. See [Box authority](130-box-authority.md).
- **Per-chat scope bindings** (`scope <name>` on a chatKey) — same shape, one
  layer over: two doors into one box binding different scopes recreates door-level
  authority. Retired with the above; until then, a known hole.
- **Per-agent `tools`** — kept, as labour shaping under §0's confidentiality rule.
- **PolicyGate approvals** — done (INV-539). `fingerprintOf` takes the *subject*,
  and the orchestrator passes the agent's box, so a standing or session grant
  given while Ada asked covers Bo in the same box and nothing in another box. A
  **`once` approval is consent to one action, not authority** — it re-asks per
  occurrence, so it cannot create standing unequal reach. `policy.test.ts` pins
  the matrix: asked once, allowed for the box's other agent, still asked in a
  different box. Grants recorded before this keyed the agent id and simply stop
  matching, which is the fail-closed direction: the next identical action asks.
- **Document reading is a box capability, not a door property.** A per-channel
  doc reader authorizes with that app's credentials, so two doors on one box
  would give the same worker different document reach depending on ingress —
  doors selecting authority, exactly what this model forbids. The box's
  document-reading credential is the set of every configured door app, tried in
  turn (INV-871): which door a link arrived through is irrelevant to whether it
  can be read — the readable set is the union of what each app's tenant grants,
  the same through every door, and no credential enters the prompt. One app
  alone (the grandfathered channel's, the earlier rule) holds within one tenant
  and fails across two: tenant A's app cannot see tenant B's documents at all.
  The arriving door's app is tried first only because it is likeliest to succeed.

## 4. Names are labels; ids are identity; incarnations revoke

- **Installation**: every id below is scoped to one installation. Two installations share no
  Principal, identity, box or token. The one crossing is an organisation's side door (docs/33
  §8): a token the organisation issued to one of its own Principals, so the work runs as that
  Principal and is recorded there (docs/95 §5).
- **Box**: opaque `id`; agents and channels bind to it. Destroying a box retires
  the id forever — a new box under the same display name is a new id and inherits
  nothing (class, token, agents, schedules die with it). No generation counter on
  boxes: id retirement already provides the guarantee, and a second mechanism
  with the same job would just be a second thing to get wrong.
- **Channel**: immutable `id` mints identities and chatKeys. `name` is a display
  alias; renaming touches nothing persistent. The existing singletons are
  grandfathered as ids `feishu` / `dingtalk` / `telegram`, so every recorded
  chatKey, allow-list entry, scope binding, digest, schedule and conversation
  mapping keeps working.
- **Incarnation, precisely.** Two different events were one field in v3:
  - **Secret rotation** (same app, new secret): vendor subjects are unchanged and
    identities must survive. No incarnation bump.
  - **Namespace replacement** (different app, different tenant, different bot
    under the same door): vendor subjects may collide without meaning the same
    person. Bump the channel's `incarnation`, and the stamp is checked wherever a
    vendor-scoped string is durable, not only on people:
  - **Identity uniqueness is `(channelId, incarnation, vendorSubject)`.** A link
    from an older incarnation no longer resolves — mechanically, because the
    resolver compares, not because a config field changed somewhere else.
    Relinking is ordinary knock/bind, **linearized**: a knock records the
    incarnation it was observed under, and the eventual approval commits
    only if that incarnation is still current and no current link exists for the
    subject — compare-and-set, so a knock from the old tenant approved after the
    switch stamps nothing into the new one, and two concurrent binds cannot
    create competing links. (Today a pending knock carries only the plain
    identity string and duplicate identities resolve last-write-wins; both are
    what this rule replaces.)
  - **Chat references carry the stamp too.** Schedules, digests, conversation
    mappings and transcript references persist chatKeys today as raw
    `feishu:oc_x` strings, and outbound delivery picks its adapter by prefix —
    so after a replacement, an old timer would post into whichever tenant now
    holds the door, and colliding vendor chat ids would resume the old tenant's
    conversation history. Every durable chat reference is therefore an
    incarnation-stamped ChatRef, resolved fail-closed against the channel's
    current incarnation: stale → a reported dead letter, never a delivery to
    whoever holds the door now. Conversation identity is incarnation-scoped for
    the same reason. Legacy records migrate into the grandfathered incarnation
    explicitly.

## 5. The audience statement is derived from the members

The permanent label (docs/18 §3.1) derives from the box's `members` — the set
admission actually checks — not from doors and not from free text:

- one member: named for that person (and until enforcement lands, labelled
  未生效, exactly as `access.test.ts` already pins).
- `everyone`: "anyone this installation admits, through any door of this box or
  the web" — doors listed as illustration, never as the boundary, because web,
  MCP and invite codes admit people no door ever saw.
- an enumerated subset: name the set (the department, the team) — only once
  membership is enforced; degraded honestly to the `everyone` wording until then.

A door's vendor-side population (which groups a Feishu app is in) changes with no
event here and can never be the label's source. Free text may decorate; it may
never narrow.

## 6. One normative document

This file is normative for the domain model. **docs/18 must be amended in the
same change that implements any of this** — it currently specifies immutable
`boxName` on the agent and classes under `config.boxes[name]`, which is the
name-reuse bug §4 exists to kill, and its `classifyBox` lookup is keyed by a URL
in attached deployments (handoff claims review #1), which `boxId` must also fix.
Until that amendment lands, implementers follow *this* file's §4 and treat
docs/18's naming as superseded. Migration from `boxName`/`config.boxes[name]` is
specified with the amendment: fail closed on ambiguous or missing mappings.

Also out of scope here, unchanged: docs/09's control-plane tenancy is a different
level and this installation-level model does not bridge to it; `SendToAgent`
across boxes stays docs/18 §5's open decision (doors no longer produce the
oracle; agent-to-agent still can); harness initiators (schedules, MCP, web
prompt, restart) still carry no box context and are docs/18 step-5 work; where
second-app credentials live is a docs/15 decision before build.

## 7. Build items

The v4 review caught an ordering bug here: items 1–4 required `boxId` relations
that item 5 was postponing, so an implementation would have had to ship an
intermediate format needing exactly the ambiguous migration §6 forbids. Fixed:
the box's *identity* arrives first; its *membership machinery* stays late.

1. **The grandfathered box, first.** Mint the opaque id for today's box; backfill
   `boxId` onto every agent and (as they are created) channel records;
   `defaultAgent ∈ door's box` validated from day one; the docs/18 amendment
   (§6) lands in this same change. Membership stays `everyone` — no new
   authorization, only identity.
2. Channel records with immutable ids and incarnations; registration loop
   replacing the env singletons (grandfathered rows for feishu/dingtalk/telegram).
   **This item is one atomic namespace-safety migration**, because shipping
   incarnations without it is worse than not shipping them:
   - incarnation-stamped ChatRefs for **every** durable chat address — schedules,
     digests, conversations, **and delivery/transcript records** (`deliveries.ts`
     stores a raw chatKey that restart recovery sends through; crash → namespace
     replacement → recovery must produce a reported dead letter, and that exact
     sequence is a test);
   - Principal identity links backfilled into the grandfathered incarnation, with
     storage-level `(channelId, incarnation, vendorSubject)` uniqueness and the
     §4 CAS applied to **every** identity writer — knock, bind, invite, and the
     bulk principal editor, which today accepts identity arrays outside knock/bind;
   - namespace replacement and new binds are disabled until the migration
     completes; legacy plain-string records fail closed, not last-write-wins.
3. Prefix parameterization: hardcoded `feishu:` sites (15+ in `feishu.ts`, log
   lines included; dingtalk and telegram equivalents) become `${channelId}:`.
4. Per-door routing: `defaultAgent`, box-roster `@Name`, roster verb, unknown-`@`
   correction from the same list. Document reading becomes the box capability of
   §3 — every door app, tried in turn, serves every door, replacing the
   orchestrator singleton. A per-channel reader lookup (each door reads only
   with its own app) is exactly the door-selects-authority bug and is not the
   implementation; the arriving door only orders the attempts.
5. The `members` set on the box record; bind writing box membership (and
   link-only, never mint, on single-member boxes); the knock/bind CAS of §4.
6. **Grant subjects to the box — by inventory, not by category.** The shipped
   authorization subjects are: `visibility`/`ownerUserId` in web auth, vault
   grants naming `agent:<id>`, `principal:<id>` and `*`, agent `scopeId`,
   chat-scope bindings, and **PolicyGate session/standing approvals** (§3's
   decided default: reusable grants move to box subject, `once` stays consent).
   Each migrates to a box subject or is removed; anything ambiguous **fails
   closed** pending operator assignment. The acceptance test is a full matrix:
   every agent in a box must yield identical drive, secret **and policy**
   decisions for every admitted caller, across channel, web, MCP and VNC
   admission paths, and for the caller-less initiators of §2 (schedules,
   restart/resume, audit).

**1–4 deliver: a second door into today's box** — same authority, another
entrance, `defaultAgent` of its own, on a box that already has a real id. **5–6
deliver isolated authority** (a box whose member set is not `everyone`); they
must not start until the §2 membership gap, the §4 incarnation semantics, and
the §6 amendment are implemented together, in that combination.

**Decided by the owner, 2026-08-29: 5–6 are deferred until multiuser exists.**
The ruling, in full: a private box is not the vault comparison and not a broker —
it is a *special-made box*, usable by exactly one person and **invisible to
everyone else** (stronger than a label: the others don't see it at all). There
are no department boxes as a concept of their own; when multiuser arrives, other
boxes follow department-level authority. And until there is a multiuser
mechanism, none of it is buildable honestly — **today every box is shared, and
says so**, which items 1–4 already made true. This answers the v4 reviewer's
"docs/18 has no user" gate: the user is the owner, the use case is a one-person
box, and the schedule is "with multiuser, not before".

## 8. Appendix, 2026-09-10: the eight primitives, and where a capability lives

Decided with docs/50 (the enterprise reading of Claude Tag through six lenses). This
appendix adds no third gate. It names the things §0–§7 already talk about, says what each
may carry, and settles the one question §3 left open: where a *capability* is attached now
that per-agent and per-chat scopes are retired.

### 8.1 The primitives

| Primitive | Is | Owns / carries | Claude Tag's word |
| --- | --- | --- | --- |
| **Installation** | one host process, one Principal roster, one config | the default **Bundle**, the org-level instructions, the doors, the boxes | Organization |
| **Box** | a room and a machine: the inner gate and the runtime in one | `members`, its **Bundles**, box-level instructions, its shared-memory shard, its desktops, its logins, its egress list | Workspace + Environment |
| **Door** | a channel record: a way in; who a message reaches is decided from who wrote it (§2 Routing), and `boxId` names the box of its `defaultAgent` | `boxId`, `defaultAgent`, incarnation, name rules, guest toggle. **No authority.** | Channel |
| **Agent** | a worker in one box | persona, model, `tools` (labour shaping only, §0), its own memory | — |
| **Session** | one person-opened turn on an agent's conversation | the turn ledger, the transcript entries | Session |
| **Routine** | a time- or event-triggered turn, a file in the box with provenance | schedule, trigger, deliver-to | Routine |
| **Environment** | how a box is provisioned: docker, attached, compose, kubernetes, and (docs/50 G5) a desktop-less host | the provisioner and its health | Environment |
| **Bundle** | a named, reusable set of capabilities | `skills`, `mcpServers`, `connectors`, `secretIds`, `egressHosts`, `repositories`, `instructions` | Access Bundle |

The ownership chain is Installation → Box → Agent. A Door points at a Box and grants
nothing; two doors into one box are two entrances to the same authority, which is §2
restated.

### 8.2 Inheritance is union downward, then labour narrowing

A box's *effective* capability is the union of the installation's default bundle and every
bundle the box lists. An agent's *offered* tool set is that union narrowed by its own
`tools`, under §0's rule: narrowing may shape labour, it may never be the only thing between
an agent and a secret. Bundles stack; a conflict between two bundles (the same MCP server
name with different configuration) is an error at load, not a silent override. Instructions
concatenate installation → box → agent, in that order, as separate prompt sections.

MCP tools are named `server__tool` and arrive with the server, after any `tools` list was
written, so a list of exact names could only withhold every one of them (INV-759). A list
therefore names a service as `server__*`, or every service the box's bundles carry as
`mcp:*`. Both only narrow: they match nothing a bundle did not give the box, never a built-in
tool, and a chat's scope intersects them like any other entry. The starter team and the
catalog name `mcp:*`, except the reviewers, which may not change what they review and so get
no service whose tools might write.

### 8.2a What a call does, and who it reaches (INV-691)

Consent is spent where an action reaches past the box and the person who asked, not where it
writes. `side-effects.ts` declares every built-in tool once — `observe`, `self` (the box, the
agent's own records, the board, the team, the requester), `reach` (an outside service, an upload,
any MCP or extension tool, whose inside we cannot see), `spend`, `credential` (a secret, the
person's machine, who can act) — and the box's per-call finding (INV-401) raises any call to
`irreversible`. A click in a page is `self` until the box says that click pays; counting every
click would bury the few that matter. A guard test holds the declaration to the real tool list in
both directions, because the table it replaced named a tool that did not exist.

Typing is sending (INV-895): a value in a page's field is the page's the moment it is typed,
submitted or not. So the box raises a `type` to `irreversible` too, before the keystrokes, when
the field (its `autocomplete`, type, name or label) or the value itself (a phone number, an ID or
card number that checks out) says it is the person's phone, email, address, date of birth, identity
or card — naming the kind of data and the site that would receive it, and the card shows the value.
A page on this machine is not asked about, nor the email or phone of a form that also wants a
password: signing in is what naming the site asked for, and the password itself goes through
`fill_secret`, bound to the site and the form's submit targets (INV-893). A consent covers that
value for that site; an earlier "go ahead" in the conversation does not. `computer` typing through
the desktop is outside this gate; the auto-review reviews it instead (shadow unless enforced).

The gate reads it in three modes (`AGENTBOX_TIER_GATE`): **shadow**, the default, changes no
decision and writes `tier` and `wouldAsk` on the `checked` row, summarised on the settings page;
**enforce** asks for `reach`/`spend`/`credential`/`irreversible` the way an operator list would, so
an operator's allow rule lifts it the same way; **off**. RunOnHost and the box's irreversible
finding ask in every mode, as before.

The consent card carries a short phrase for what the tool does — "run a command on the person's
own machine" — from the host's declaration only, never from the agent or a skill, and **beside**
the verbatim description rather than inside it: the fingerprint covers the description, and a
standing grant must not change meaning because a phrase was reworded.

### 8.3 What is *not* a place for a bundle

- **A door.** Rejected again here for the reason §2 gives. Claude Tag attaches bundles to
  channels; docs/50 §4 says why we do not, and notes the analysis it came from predicts
  Claude Tag will drop channel-level configuration itself.
- **An agent.** A bundle on an agent is the per-agent scope of §3 under a new name.
- **A chat.** Same, one layer over.

### 8.4 The Scope retirement path

`Scope` (`src/host/scopes.ts`: `tools`, `secretIds`, `egressHosts`, `filesRoot`, `chats`) was
the first attempt at a bundle, attached to the wrong subjects. It retires field by field:

| Scope field | Goes to | Note |
| --- | --- | --- |
| `tools` | `Agent.tools` (already there) | labour shaping stays on the worker |
| `secretIds` | `Bundle.secretIds`, granted to the box | vault grants gain a `box:<id>` subject; `agent:<id>` grants migrate or fail closed (§7 item 6) |
| `egressHosts` | `Bundle.egressHosts`, enforced per box by the relay | today declared, not enforced (docs/10 S-8) |
| `filesRoot` | `Bundle.repositories[]` with `{path, mode}` | the "local project" of docs/50 G5 is one of these |
| `chats` (chatKey → scope) | removed | doors route; nothing binds authority to a chat |
| `scopeId` on an agent | removed | the agent reads its box's bundles |

The migration is one change with a script: every existing scope becomes a bundle listed on
the box its agents live in; a scope bound to a chat is reported and dropped; anything
ambiguous fails closed with the operator named. The acceptance matrix of §7 item 6 covers
it: every agent in a box yields identical secret and policy decisions.

### 8.5 The six-lens checklist

Every enterprise-facing change from here on says which of these it serves, and any change
that touches one is reviewed against the others:

1. **Primitives** — which of the eight does it add to or alter; does it create a ninth?
2. **Data** — who owns the record; where in Installation → Box → Agent does it live; what is
   append-only?
3. **Product detail** — is the control per place (box) rather than per person?
4. **Memory** — which shard does it read and write; does it leak across boxes?
5. **Audit** — which ledger records it; can it be cut by box and by time range?
6. **Runtime** — which environment runs it; what may it reach on the network?

docs/50 §3 carries the inventory of where we stand on each, and docs/36 §4 tracks it.
