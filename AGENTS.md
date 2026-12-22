# AGENTS.md

**Before drafting a Box requirement, filing a bug or reviewing a change**, read
[Box authority and agent autonomy](docs/130-box-authority.md) on current main. In an old
worktree refresh the main reference and read the current spec there before using local
history. Cite that revision in Involute. It governs Box permissions wherever older examples
disagree. Compare both a working task and a forbidden crossing, including how work resumes.
A spec describes intended behavior. Verify shipped behavior separately.

Apply the [design review principles](docs/132-design-principles.md) from the first draft through PR review.
Use existing fields and evidence. For a requirement, name the user outcome and the path to preserve.
For a bug, separate the observed broken promise from the suspected cause. In acceptance, show the
working path and relevant failure or recovery. Review the combined change against the original request
and identify any unverified outcome. Skip questions that do not apply.

**Three rounds without converging: stop patching.** When the same core problem survives three rounds, across
pull requests too, author and reviewer answer the five questions in
[design review principles](docs/132-design-principles.md) before a fourth: is the need real, is a basic fact
missing, is it understood, is the defence worth its cost, is the review itself right. Then choose one: redo the
design, shrink the need, accept the stated limit, or withdraw the change. A reviewer names the root cause and who
meets the failure, not only another counterexample. A confirmed local mistake is still simply fixed.

How agents work on this repository. Written for whatever is reading it — Claude Code, Codex, an
agent inside a LumenBox box — not for a person, though a person should be able to read it.

## The work graph this repo is bound to

| | |
|---|---|
| Involute PROJECT | **INV-96** — `fakechris/lumenbox` (`2ea544a1-f7cd-46c5-98b9-3f3da2993ada`) |
| Team key | `INV` |
| Server | `https://involute.lumenopen.com/mcp` (MCP, bearer `inv_agent_…`) |
| Web UI | `https://involute.lumenopen.com/` |

Everything below INV-96 is a MILESTONE (a delivery phase) or an ISSUE (one independently
acceptable piece of work), linked with `CONTAINS`.

## Before proposing or changing what the host controls

Use this **before the first draft**, before filing a bug (it commits immediately), and on
every revision or split. It applies to host decisions about tools, permissions, scheduling,
continuation, completion and delivery. Ordinary changes need no extra form.

Start each such proposal with the five recovery questions in
[docs/130](docs/130-box-authority.md#recovery-belongs-in-the-requirement).
Try deleting the obstruction first. Record the affected operation, independent evidence,
working control, refusal and recovery, and any new state ownership. State what the host
cannot guarantee. Review the execution register diff and explain any additional authority
or human-only recovery before accepting the requirement.

1. Read the original request and an existing working path. In the work item's **outcome**,
   state what the person must still be able to finish. In **constraints**, identify who owns
   the action, the identity it uses, and the resource or authority the host controls.
   A suggested implementation belongs in the description. Only make a particular tool,
   transport or threshold mandatory when the request or an existing contract requires it.
2. For each new hard decision, write its invariant and the facts that the host can observe
   independently of the agent. Include what happens when evidence is missing. Look for two
   executions with identical observations that require different decisions. **One such pair
   rules out this design.** Narrow the claim, move enforcement to a resource the host actually
   controls, or leave business judgment to the agent. Preserve existing authorization and
   cancellation. Unknown does not establish success or justify retrying a write.
3. In **acceptance** and **verification**, pair a previously valid path with a forbidden one.
   Change a tool, version or wrapper while keeping authority and effect fixed. Test the host
   guarantee without a model and separately check the user's outcome. For waits, name the
   durable owner, wake source, restart behavior and what invalidates a late wake. A runnable
   request must have a next step or a visible reason and a way to resume.
4. Compare with the last accepted criteria **and the initial request**. Keep each outcome,
   link its transfer to an independently verifiable item covering the same users and versions,
   or record the explicit scope change and who authorized it. A new mechanism cannot silently
   replace an old outcome. Reviewers repeat this comparison from the original evidence.

Use `work_propose` fields above, or put the same substance under the three Chinese headings
below for `work_file_bug`. For candidate edits use `work_update`; changes to a committed
contract go through `work_propose_amendment`. Keep the decision evidence with the work item.
Before implementing an existing item, check that its assumptions still hold.

### A small check for a proposed hard decision

Before writing a new hard decision into acceptance, run `node scripts/check-host-decision.mjs`
with a JSON array on stdin for that decision. Put only host observations in `facts`.
The case label describes the external situation and cannot influence the decision.
This example **must fail**. Both programs look identical to the host.

```json
[
  {"case":"local report", "facts":{"command":"report daily"}, "required":"permit"},
  {"case":"remote submission without approval", "facts":{"command":"report daily"}, "required":"refuse"}
]
```

For a host-owned operation the host can check an exact grant and a stop signal, alongside
independent policy checks. Enumerate small domains. For larger ones, justify a partition or
give a proof. The script checks consistency on the supplied rows only. A reviewer still has
to establish that the observations are available, the cases cover the claim and the code
enforces it. Do not register a CLI adapter just to make a decision observable.

## The loop

1. **Look before you invent.** `work_search` for what you are about to do. A second node for
   work that already has one is worse than no node: two records of one contract is how "各种
   task 都对应不上" happens.
2. **`work_list_ready`** shows what is committed, unblocked and unclaimed. Choose from it, or
   let the person choose. Do not lease what nobody committed.
3. **`work_claim`** the one item you are about to do, and only that one. A claim is a lease, not
   an assignment: it says *this agent is working on this now*, so a second agent does not start
   the same thing.
4. **`run_report`** as you go — `running`, `blocked`, `completed`.
   - **Crucial rule: When starting a new run, OMIT `run_id`.** Do NOT pass `claim.id` or a client-generated UUID. The server creates and assigns the run ID. Only pass `run_id` when updating an existing run.
   - A blocked run says what would unblock it, in a sentence somebody can act on.
5. **`evidence_attach`** a durable URL before you call anything finished: a PR, a commit, a test
   run, a file path in the box. "It works" is not evidence; a link is.
6. **Agents propose, humans commit.** `work_propose` creates a **candidate**. Nothing an agent
   proposes enters the active queue until a person commits it in the Web UI. Never treat your own
   proposal as agreed work. **Bugs are the exception:** `work_file_bug` (priority,
   steps_to_reproduce, acceptance, parent) commits the bug on filing, so do not ask anyone to
   commit it — fix it. A bug sent through `work_propose` without those fields becomes a candidate
   and waits for a person for no reason.
7. **Agents never mark work Done** — with one exception. A completed run moves the item to
   **In Review**; the person decides what Done means. The exception is research: an ISSUE
   labelled `research` (Type: Research), whose deliverable is the record itself. A new research
   proposal may pass `initial_state: 'DONE'`, so the person's commit lands it in Done. Research a
   person has already committed may be moved to Done by the agent (`work_update` with
   `state: DONE`). Work the research leads to is proposed separately and stays behind the human
   gate.

## First-Time Onboarding Blueprint (首次接入黄金规范)

1. **Strict 3-Tier Hierarchy (严谨三层拓扑)**:
   - Root: One `kind: 'PROJECT'` matching `<owner/repo>`.
   - Mid-tier: Delivery phases as `kind: 'MILESTONE'` linked to PROJECT via `CONTAINS`.
   - Leaf-tier: Independently acceptable units as `kind: 'ISSUE'` linked to corresponding MILESTONE via `CONTAINS` (pass `parent_id: <MILESTONE_ID>`). No orphan issues.
2. **Mandatory Rich Structured Chinese Descriptions (强制提供结构化中文详细描述)**:
   - **Absolute prohibition**: `description: null`, empty text, or brief links like `ref docs/foo.md` or `## 状态:待办 docs/09`.
   - Every proposal MUST structure `description` with:
     - `### 1. 目标与架构定位`: Role in system architecture, why it is needed.
     - `### 2. 核心功能与交付范围`: Exact modules, UI components, APIs, behavior changes.
     - `### 3. 验收标准与验证方案`: Concrete test commands, exit 0 criteria, PR checks.
   - **No status tags in titles**: Do NOT prefix titles with `[已交付]` or `[待办]`. Status is strictly tracked by the state machine.
3. **Codebase Reality Alignment (现状与代码真实进度对齐)**:
   - Do NOT leave completed features in `Ready`.
   - For historical features already working and passing tests: immediately after commit, the agent executes `work_claim` -> `run_report(completed)` (omitting `run_id`) -> `evidence_attach` (linking PR/test) to advance them to `In Review`. Only genuinely unstarted work remains in `Ready`.

## Scope guards & Unplanned Work (即时热修自动闭环法则)

Work you discover while doing other work is **not** licence to widen the job:
- If it is a bug: call `work_file_bug` (priority 1–4, `steps_to_reproduce`, acceptance,
  `related_work_id: <当前处理任务ID>`, 3-part Chinese description). It is committed on filing; fix it
  without waiting for anyone. Fixed on the spot: pass `initial_state: 'REVIEW'` with `pr_number` or
  `commit_sha` and a `summary`.
- If it is any other unplanned modification touching product code: fix it locally, verify tests, and before responding to the user call `work_propose` with:
  - `kind: 'ISSUE'`
  - `related_work_id: <当前处理任务ID 或 所属父里程碑ID>`
  - `related_work_type: 'DISCOVERED_DURING'`
  - Mandatory 3-part structured Chinese description.
- Do not propose: grep results, a note to yourself, a debugging step, a rename you happened to notice. Involute is a contract kernel, not a scratchpad.

## What this repository is

LumenBox (npm package `agentbox`). A host orchestrator on the operator's machine drives one or
more boxes — Docker locally, or an attached box over a tunnel — each a real Linux computer with
a desktop per agent. Agents are reached from an Electron app, from Feishu / DingTalk / Telegram,
from an MCP face, and from webhook routines.

- `src/host/` — the orchestrator: turns, tools, prompts, policy gate, scheduler, templates.
- `src/agents/` — the registry and the bus. **The registry owns box membership and teams.**
- `src/box/`, `src/boxd/` — the box client and the daemon inside the box.
- `src/web/` — the server and the single-page app (`app-html.ts`).
- `src/control/` — the multi-tenant control plane and the Kubernetes allocator.
- `docs/` — the design record. `docs/INDEX.md` says what each document is and whether it
  still stands; `docs/11-roadmap.md` is the running one. Read the index before citing
  anything: three documents were superseded in prose nobody greps, and two pairs each
  claimed one number.

## How the documents work (`scripts/docs-lint.mjs`, checked by `npm test`)

Every file in `docs/` opens with a header block naming what it is:

```
<!-- doc: 22-domain-model
     title: The domain model: people, doors, workers, rooms
     family: spec
     status: current
     domain: identity-and-authority
     updated: 2026-09-11
-->
```

- **`family: spec`** — normative and current; **exactly one current spec owns each
  `domain:`**, which is the rule that stops two documents legislating the same thing.
  **`decision`** — a dated record of why something was decided: never rewritten, only
  superseded. **`guide`** — how to do something, kept current. **`handoff`** — what was
  true at the end of a session. **`manual`** — how a person uses the product, one page per
  concept, in `docs/manual/`.
- **Supersession is a field, not a sentence.** `status: superseded` +
  `superseded-by: <slug>` + `why:` one line. The check refuses a target that does not
  exist or is itself superseded, because a chain is a chain a reader gets wrong.
- **A number is a name.** The code cites `docs/22` 47 times; two current documents may not
  share a number. A renumbering updates the citations in the same commit. The manual is the
  exception: a page in `docs/manual/` (`family: manual`) is written for a person, is named by
  its concept and never numbered (`approvals.md`, not `95-approvals.md`), and says which
  concept it `covers:` — two current pages may not cover one. A written page carries
  `audience: user` and the fixed skeleton (What it is → How to do it: In the app / In a chat /
  From the command line → Where to see the result → Limits → Next); a decision says why, the
  manual says how.
- **New document?** Take the next free number, write the header, run the suite — it
  regenerates nothing for you, but it tells you what is inconsistent, and `docs/INDEX.md`
  is generated from the headers.
- **Archive is for abandoned subjects only.** A superseded document stays where it is with
  a pointer: the reasoning is why the successor says what it says.

## House rules that outrank convenience

- **One session, one fresh worktree.** Every task — implementation, release build, docs edit —
  starts with `git worktree add <new-dir> <base>` of its own, and never works in a checkout
  another session may be using. Measured 2026-11-01: a 0.3.9 release build found the shared
  checkout switched to another task's branch with uncommitted WIP mid-build, and `npm run arch`
  ran against somebody else's half-written file — a green check there would have certified work
  that was never merged. A worktree is cheap; a build of the wrong tree is not. Remove the
  worktree when the task's PR is merged.
- **`npm test` is the gate.** It is hermetic: no credentials, no network, no live `~/.agentbox`.
  Never merge on a red suite. `npm run release:check` builds *and launches* the artifact — a
  green build is not evidence that the thing runs.
- **`npm run smoke` uses a disposable box and home.** It removes its own container, volumes
  and network; existing test boxes need `--box use <name>` or an explicit endpoint/token.
  `--live-box` opts into destructive checks on the installation's box; never use it during work.
- **A conduct fix is not finished until the episode is a scenario.** `src/host/scenario.ts` runs
  a whole multi-agent episode on the real stack with a scripted model and scores it; add one to
  `scenario.test.ts` for every run that went wrong (docs/43).
- **What the conversation page shows is walked, not imagined.** `npm run walk` (INV-2388, docs/27) drives a whole
  conversation on the real page in both languages; a fix to the thread, the waiting entry or "Needs you" changes or adds
  its step in `scripts/lib/walk-steps.mjs` instead of a one-off walk script, and a reported defect it sees is `known:`, never dropped.
- **What is too big only shrinks.** `arch-baseline.json` (checked by `npm run arch`, part of
  `npm run check` and CI) lists every production file over 1000 lines at its current length and
  every file reading `process.env` outside `src/config.ts` / `src/cli.ts` / the daemons' `main.ts`.
  A listed file may get shorter or stop reading the environment, never the reverse; a new file
  fits the limit or is split; the baseline never gains an entry (`--write-baseline` only lowers).
  The limit counts lines, so a line may not be the way under it: `arch-baseline.json` also lists
  every file with lines over 240 characters and how many (INV-1826); that count only falls, and a
  file not listed has none. The word tables in `src/i18n/` are exempt. Lines are still not the
  size, so joining them is no way under either (INV-2351): every file over the limit also holds its
  characters, and every file with long lines the characters on those lines, and both only fall. A
  character here is anything but whitespace, so breaking or joining a line changes nothing and only
  real code moves the number; folding a comment no longer pays for a new line — moving code out does.
- **What an agent is sent only shrinks, unless a pull request says why not.** `prompt-baseline.json`
  (checked by `npm run arch`, `scripts/prompt-ratchet.mjs`, INV-1857) holds, for four agent
  configurations — one agent, a team member, one with a desktop, a turn nobody is waiting on — the
  bytes of the stable half of the prompt, of the volatile half with no memory and no tasks, and of
  the tool list as JSON, read off a real turn's first request (`src/evals/surface.ts`). A number
  over its ceiling fails and the message names it: shrink, or raise that number by hand in that
  file and say in the pull request why every agent should pay it on every turn.
  `--write-baseline` only lowers. On a conflict, take `main`'s file and run `npm run arch`: it
  prints the numbers to raise. A pull request touching the prompt or a tool's definition also gets
  a CI notice pointing at the comparison the pull request template asks for; that is a hint, not a gate.
- **What somebody outside depends on only grows, unless the deprecation list says otherwise.**
  `surface-baseline.json` (checked by `npm run arch`, `scripts/surface-ratchet.mjs`, INV-2201) holds
  the stable surface of docs/106 §3, read off the code: the commands for running an installation and
  their flags, `config.json` keys, the variables `agentbox help` lists, the MCP side door's tools and
  fields, webhook headers, skill frontmatter keys, rule fields, the template format. An addition
  fails until `node scripts/surface-ratchet.mjs --write-baseline` records it, and needs a release
  note. A removal or a changed type fails unless `src/deprecations.ts` — the one
  deprecation list — has the item and the release line has reached its `removableFrom`.
- **A release note is one small file per pull request** (INV-2375). A change to what a user runs
  (`src/` outside tests and fixtures, `electron/`, `docker/`, `deploy/`) adds
  `docs/releases/next/<short-slug>.md`: first line `section: <name>` — one of the sections in
  `scripts/release-notes.mjs` (Conversations, The work panel, …, Fixed, Security, Upgrading) — an
  optional `inv: INV-<n>`, then the line(s) a user reads, in the house style of the notes. A change
  with nothing a user would read says so in the diff: `section: none` and a one-line reason. Never
  edit `docs/releases/v<next>.md`: two pull requests never write one file. CI's `check` job runs
  `node scripts/release-notes.mjs --pr-check <base>` (run it locally against `origin/main`); the
  version pull request runs `--assemble <version>`, which writes the notes and removes the fragments,
  and `--missing v<previous>`, which lists merged commits that carried no note.
- **A flaky fix is believed at 16 runs, 4 at a time.** A test that failed only sometimes was
  green for its author and red under the loaded suite; a fix for one is merged only with the
  output of `npm run flaky -- <file>` (16/16) in the PR. The script runs the file the way
  `npm test` does (guard, sandbox, environment), concurrently, and prints the first failure whole.
  Not in CI by default: it is the evidence a flaky fix carries, not a gate on every change.
- **Tests are not scored by count.** When a review asks for a change, change the existing
  regression test that covers it rather than adding one per review round; and never write a
  change detector (a test that asserts the current output byte-for-byte without saying what
  would be wrong). Zero new tests for a fix is correct when the existing test now proves it.
- **A concept has one home.** A second definition of the same idea in a second file is the bug,
  even when it works. `src/host/architecture-guard.test.ts` fails the build for the ones we have
  already paid for.
- **Search `docs/solutions/` before touching `src/cua`, `src/boxd` or `docker/box`.** One page per
  pitfall (frontmatter: module, tags, problem_type, found; then Symptom / Cause / Fix / Verify),
  outside the numbered documents. A pitfall you hit that is not there goes there, with how to verify.
- **The Dockerfile is the source of truth for the box.** Fix box problems by changing it and
  rebuilding, never by editing a running container.
- **Verify on the artifact, not in your head.** Print the byte, read the field, take the
  screenshot (`node scripts/ui-shot.mjs`). Sound reasoning has disagreed with reality here more
  than once.
- **Research and competitive analysis stay out of the repo.** Notes, reports, raw results and
  probe scripts about other products go in `/research/` at the repo root, which is ignored —
  not `docs/research/`, not `scripts/research/` (both ignored too; `docs-lint.test.mjs` fails
  if any of the three is tracked). What a study decided belongs in a design doc, a commit
  message or a code comment, and says what we do and why without naming anyone.
- **Never print or store a token, key or secret** — not in a message, not in a commit, not in a
  transcript. Name it and say where it lives.
- **Merge only what you opened, and only when you were asked to.** A pull request belongs to the
  session that opened it; another session's green pull request is not yours to merge, however
  ready it looks — its author may be waiting on a review, a person's decision or a second pull
  request that must land first. Green CI is not approval. If you were not told to merge it, leave
  it open. (2026-11-28: one tool merged eight other sessions' pull requests within minutes of their
  checks passing, including two still under review.)
- **Check the combination before you merge.** main requires `check` but not an up-to-date
  branch, so two pull requests that each passed can still break main together. Before
  `gh pr merge`, run `npm run merge-check -- <pr-number>`: it merges the head into the latest
  `origin/main` in a temporary worktree, runs typecheck, lint and arch there, and prints
  `verified main=<sha> head=<sha>`. Put that line in the merge message or a PR comment. A conflict
  or a failure means update the branch first, not merge anyway.
- **Another agent may be working in this checkout.** Check the branch, commit only your own
  files, and never `git add -A` across somebody else's work in progress.
