<!-- doc: 122-skill-provisioning
     title: Skill provisioning: installs and state that survive a box rebuild
     family: decision
     status: current
     updated: 2026-12-07
-->
# Skill provisioning: installs and state that survive a box rebuild

2026-12-05. A decision record, written against `origin/main` 27064beb. It fixes where a program a
skill needs is installed, where that program keeps its state and sign-in, how the host knows the
box still has both, and what is refused when a skill is published. It builds on the set-up
contract of the organisation's skills ([docs/109](109-organisation-onboarding.md) §5, INV-2222)
and on the work-volume installs of INV-2732; what a box keeps across an image update is
[docs/12](12-upgrades.md) §1. The implementations are INV-2744 (failure episodes), INV-2745
(placement and state), INV-2746 (one contract for every skill) and INV-2747 (publish gate). Every
"today" below carries the line it was read from.

## 1. Why this is written

A box was rebuilt on a new image. An agent had installed a command-line tool it reports through
into `/usr/local/bin`, and the tool had kept its sign-in in a directory of its own under the home
directory. Both were in the image layer, so both were gone. The agent's timed runs went on, each
one finding the tool missing and writing a status line instead of doing its work, until a person
looked.

The tool is not the subject. The same accident is open to every skill that needs a program from
outside the image, and most of the machinery that should prevent it already exists. This record
is about the gap between the two.

## 2. What the code does today

**What a box keeps.** The work volume (`/home/box/work`) and the `.config` volume; everything
else is the image layer and goes at the next rebuild (docs/12 §1; `src/host/org-skill-setup.ts:11-13`).

**What INV-2732 already moved onto the volume.** The image sets one tools directory on the work
volume, `LUMENBOX_TOOLS=/home/box/work/.lumenbox/tools`, and points npm's global prefix and cache
and uv's cache, tools and Pythons into it (`docker/box/Dockerfile:368-387`). `${LUMENBOX_TOOLS}/bin`
and npm's global `bin` are on `PATH` after the image's own directories (`Dockerfile:387`), and a
login shell gets them back from `/etc/profile.d/lumenbox-tools.sh` (`Dockerfile:429`). So
`npm install -g` and `uv tool install` survive a rebuild now. What INV-2732 does not cover is a
program fetched some other way (a release binary, a `curl | sh` installer), and **a program's own
state**: a CLI that writes its sign-in to `~/.<name>` loses it at the rebuild even when its binary
is on the volume.

**The set-up contract.** A skill may declare `install:` / `installed:` and `sign_in:` /
`sign_in_start:` / `signed_in:`; `install:` without `installed:` (and the sign-in lines without each
other) is a problem that stops the skill loading (`src/host/skills.ts:183-195`). Every skill in a
box is parsed for it (`skills.ts:541`). The lines run in the skill's own directory with only
`LUMENBOX_WORK` exported (`org-skill-setup.ts:150-153`); `LUMENBOX_TOOLS` reaches them on the image
through the `ENV`, and is not set on a host box.

**Whose skills it applies to: only the organisation's required ones.** The host hands set-up to
`OrgSkillSetup` from one place, the organisation library's required skills
(`src/host/org-skill-sync.ts:399-402`, `408-411`), and the skills index carries what is owed only
for a required organisation skill (`skills.ts:803`, `org-skill-sync.ts:415-417`). A skill an agent
wrote, one a template brought, one a tool bundled: parsed, never checked.

**When the checks run.** After a box is synced, and right after a person agrees
(`org-skill-setup.ts:238`, `262-280`). A sync pass runs from a timer and from every connect
(`org-skill-sync.ts:8-11`, `304`, `418`), and a box whose connection is not the one it was last
synced over — restarted, recreated, updated — gets a full sync, which ends in `check()`
(`org-skill-sync.ts:264`, `292`, `408-409`). So a rebuilt box **is** checked when it comes back.

**Why the rebuilt box is told nothing.** `told` is a set of `box/slug/digest`, written to the
ledger and read back at start, and nothing removes from it (`org-skill-setup.ts:161`, `181-195`).
`check()` skips a skill already in it (`:272`) and `due()` returns nothing for it (`:305`). It is
added when a turn a person opened ends having carried the line (`noteTurn`, `:322-336`; the
person test is `:326`). After that, for the same lines in the same box, the host never checks and
never says it again — and the rebuild keeps the box id and the digest. Timed runs do carry the
line until a person's turn closes it, because `due()` carries in any turn (`:283-316`); after
that, they carry nothing either.

**Placement at publish.** `setupWarnings` reads the install line, the `installed:` and `signed_in:`
lines and the script the install runs for `sudo`, a system package manager, a global npm install,
`pip install` without a target, a system directory, and a home path that is neither the work
volume nor `.config` (`org-skill-setup.ts:52-59`, `66-84`). It is shown to the Admin who reviews
an offer and who publishes (`src/web/org-skill-routes.ts:125`, `145`, `214-215`), not to the
member who offered it (`:104`, `:116`). It is a warning by decision: "A warning, never a refusal:
a line of shell cannot be read for certain" (`org-skill-setup.ts:15-16`).

**The worked example is out of date.** `src/host/fixtures/org-skill-hello/` puts its binary and
state under `$LUMENBOX_WORK/.tools` (`SKILL.md:5-8`, `scripts/install.sh:4`), a second tools
directory beside the one INV-2732 made.

## 3. The rule

> **The check line is the contract's memory.** `installed:` and `signed_in:` exit 0 when the
> thing is in place and non-zero when it is not, and a failing check is said again whenever the
> box goes from having it to not having it. Nothing else records whether a box is provisioned.

The decisions below are what that rule needs.

## 4. Decisions

### 4.1 One tools location, and a convention for state

The convention itself is specified in [docs/93](93-skills.md) §2a (INV-2745, PR #1104); this
record keeps the decision and why. In short: the program in `$LUMENBOX_TOOLS/bin/<name>`; its
sign-in and settings in `$LUMENBOX_TOOLS/state/<slug>` (made before each set-up line runs) or in
`~/.config` for a tool that follows XDG; a wrapper `scripts/<name>` that sets the tool's
config-directory variable to that state directory and `exec`s the program, which the skill's lines
and body run (the example, `src/host/fixtures/org-skill-hello`, sets `HELLO_HOME`).

Why:

- **One directory, not two.** INV-2732 already made `$LUMENBOX_TOOLS` and put its `bin` on `PATH`,
  and `npm -g` and `uv tool install` land there; a second `.tools` beside it, as the example had,
  splits one idea in two. The set-up lines get `LUMENBOX_TOOLS` exported beside `LUMENBOX_WORK`
  (`toolsDir`, `src/host/box-paths.ts`), and host boxes get it too (`src/boxd/confinement.ts`), so
  one skill names the same place on every kind of box.
- **State is the part a rebuild still takes.** A program on the volume survives; the `~/.<name>` it
  picks for its sign-in does not. The wrapper is the one place that can stop the tool falling back
  to it.
- **`state:` stays a convention, not a frontmatter field.** A field would add a key to the stable
  surface for something the wrapper already says; revisit only if skills keep getting it wrong
  after the publish gate (§4.4) is in.

### 4.2 Failure episodes, not a permanent `told`

The permanent `told` is replaced by **failure episodes** (INV-2744, PR #1102; lines below are
`src/host/org-skill-setup.ts` on that branch, 76ad7f8f):

- **Per check line.** An episode belongs to a box, a skill and a digest, and records which of its
  two checks — `installed:` and `signed_in:` — fail. A check that newly fails opens a new episode
  even while the other is still failing; the episode is over when every check passes (`:226-242`).
  Otherwise a pending sign-in would keep the skill failing and hide an install that disappeared.
- **When the checks run.** At every full sync, whether or not anything was said before
  (`:323-345`); and, while an episode that was told is still failing, again at the end of each
  turn in that box, one look at a time per box (`lookAgain`, `:399-411`). Without the second, the
  agent's install is never seen to pass, and a later rebuild reads as the same episode. The cost:
  if the person never signs in, the check lines run again at each turn end; they are meant to be
  cheap.
- **Told once per episode, in a turn a person opened.** What is owed rides in the skills index of
  every turn, timed runs included, but only the end of a turn a person opened marks the episode
  told (`:414-426`, the person test `:416`). A new episode is told again.
- **The ledger.** A `told` line carries its `episode` and the `checks` that failed; a `passed`
  line records the checks of a told episode that pass again, so the next failure is said after a
  restart too (`:152-160`, `:209-221`). A `told` line written before episodes reads as closed
  (`:220`).
- A rebuild is therefore a new episode on the same box id: the check that passed before it fails
  after it, and the box's agents are told. That is the case that fails today.
- **Per box, not per agent.** The tool and its state are the box's; one agent repairing it closes
  the episode for all of them.
- **Check timeout stays 20 s** (`:333`). A check that times out or cannot run counts for nothing
  (`:340`): it neither opens nor closes an episode.

### 4.3 One contract for every skill in the box

The set-up contract applies to every skill the box loads, not only the organisation's required
ones (INV-2746): a skill an agent wrote, a template's, a tool bundle's, an organisation skill
that is not required. The checks, the episodes and what the agent is told are the same.

Consent stays by source:

- **An organisation skill** keeps the per-digest consent of the box's person before any of its
  lines run (INV-2222, decided 2026-11-28, unchanged).
- **A skill the box holds itself** needs no separate consent for its checks: they run as the
  box's user, in the box, and can do nothing the box's agents cannot already do there. The install
  is still run by an agent, the sign-in still by the person.

### 4.4 Publish gate: refuse what is structural, warn on what is read

The warning-only decision stands for what is found by reading shell text: `sudo`, package
managers, global installs, system paths, home paths. A pattern match on a line of shell is a
guess, and a guess does not block a publish. Refused, because they need no reading of shell
(INV-2747):

- `install:` without `installed:` — already a problem that stops the skill (`skills.ts:186-188`,
  reached at publish through `src/host/org-skills.ts:153-154`); it stays.
- An `installed:` or `signed_in:` line that names neither `$LUMENBOX_WORK` nor `$LUMENBOX_TOOLS`
  nor a script in the skill's own directory. Such a check (`command -v example`, a fixed path in
  the image) can pass on a copy the next rebuild removes, which breaks §3.

And: the warnings are shown to the member who offered the skill, not only to the Admin; and the
publish page states in one block what will be installed, where, where its state goes, and who
must sign in.

### 4.5 What the agent is told: three states

| State | Who acts | What the agent does |
| --- | --- | --- |
| **Not installed** | the agent | runs the skill's `install:` line as given; never chooses its own method |
| **Not signed in** | the person only | offers the `sign_in_start:` line's link or code and stops (docs/15) |
| **Not permitted** | an Admin | says what is refused (consent declined, a rule) and that an Admin decides |

A timed run is given the same text in its skills index and acts on it the same way: it runs an
install it is told to run, and when the gap is a sign-in or a permission it ends saying which,
rather than writing a status line in a transcript nobody opens. It does not close the telling: the
episode is marked told only by a turn a person opened (§4.2).

## 5. Known, and left as it is

- **A tool's sign-in is readable by the box's agents.** It lives on the work volume or in
  `.config`, which the agents' shell can read. Unchanged: the agents already act as the person in
  that box; a tool that must hide its token from the agent needs a different home (a credential
  the host injects), not this record.
- **The network at install time.** An install line fetches from wherever it fetches. A host-side
  copy that boxes install from would change where the bytes come from, not this contract.

## 6. Alternatives considered

- **Put the tool in the image.** Right for a tool every box needs; wrong for one organisation's
  CLI, which would ship one tenant's dependency to everybody and tie it to releases.
- **Refuse every placement warning.** Rejected for §4.4's reason: the patterns are guesses about
  shell, and a refusal built on a guess either blocks good skills or teaches authors to dodge the
  pattern.
- **Check at box start from the entrypoint.** Not needed: a reconnect already triggers a full
  sync and a check (§2). The defect was what the host did with the result.

## 7. Acceptance, for the implementations

1. **A rebuild heals.** A skill declaring the contract under §4.1; rebuild the box; with nobody
   present, its checks pass and a timed run does its work.
2. **Told again after loss.** Remove the binary or the state from the volume: the agents are told
   once; after the install, not again.
3. **Every skill.** A skill an agent wrote with `install:` / `installed:` is checked and its state
   reported like an organisation skill's.
4. **Structural refusal.** A skill whose `installed:` is `command -v example` cannot be published;
   one whose install writes to `/usr/local/bin` can, with the warning shown to its author and the
   Admin.
5. **Timed runs.** A timed run that finds "not signed in" ends saying so where the person sees it,
   once per episode.

## 8. A process that has to be up

An install that survives a rebuild is not the same as a process that is running. A listener
whose schedule is hourly is absent until the next window after a reboot, a recreate, or an image
upgrade: a missed window is not caught up, and the process is gone with the container.

A box's own skill declares that with `on_boot` and `daemon` ([docs/93](93-skills.md) §2b,
`src/host/skill-residence.ts`). The survival rule of §4 applies, and here it is a refusal: the
line must name a script in the skill's directory, a program under `$LUMENBOX_TOOLS` or
`$LUMENBOX_WORK`, or state under `~/.config`. `SKILL.md` itself is on the work volume, so the
declaration is still there after the image changes. The host reads it again when the box connects
and starts the line again. A program left in `/usr/local/bin`, or a bare command the image put on
`PATH`, is refused because the next image does not have it.

An organisation skill does not declare these lines. It publishes the program and the install.
Each box's own skill says what that box keeps running. The starter skill `skill-authoring` is
where an agent or a person reads how to write these lines. The skills index points at it on
every turn.

## 9. References

- Contract: `src/host/skills.ts` (`skillSetupFrom`), `src/host/org-skill-setup.ts` (`setupLine`,
  `setupWarnings`, `check`, `due`, `noteTurn`), `src/host/org-skill-sync.ts` (`syncDue`,
  `attachOrgSkills`), `src/web/org-skill-routes.ts`.
- The box: `docker/box/Dockerfile` (INV-2732), docs/12 §1.
- Work: INV-2222, INV-2732, INV-2744, INV-2745, INV-2746, INV-2747, INV-2748.
- The incident's evidence is kept outside the repository.
