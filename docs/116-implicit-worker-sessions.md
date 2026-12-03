<!-- doc: 116-implicit-worker-sessions
     title: Implicit worker sessions: persistent outcome owners, steerable background forks, and progressive disclosure
     family: decision
     status: current
     updated: 2026-12-03
-->
# Implicit worker sessions: persistent outcome owners, steerable background forks, and progressive disclosure

2026-12-02, building on the domain model ([docs/22](22-domain-model.md)), the fork ledger
([docs/32](32-coordination-protocol.md)), the one-front dispatch rule ([docs/42](42-front-and-workers.md)),
the delegated session protocol ([docs/81](81-delegate-session-acp.md)), the team-versus-single
measurement ([docs/83](83-team-vs-single-eval.md)), the user-work contract ([docs/99](99-user-work.md)),
and the rebuilt conversation page ([docs/92](92-web-ui.md), [docs/115](115-conversation-interaction-polish.md)).
Tracked under milestone `INV-2602` (`INV-2603` Phase 1, `INV-2604` Phase 2, `INV-2605` Phase 3).

## 1. The structural split in the current tree

LumenBox already contains seventy percent of the machinery needed for parallel, long-running
background execution, yet in daily use a multi-stream request still feels as if it requires
explicitly creating peer agents. That friction comes from splitting one job across three
disconnected mechanisms:

1. **Named peer agents (`CreateAgent` + `SendToAgent`, `src/agents/registry.ts`) hold permanent
   seats, not concurrent workstreams.** Every created agent owns long-lived memory, channel
   bindings, a dedicated sandbox desktop, and a permanent row in the sidebar roster, gated by a
   credential-tier approval. Mapping task concurrency onto peer agents produces noise and multi-hop
   drift: [docs/83](83-team-vs-single-eval.md) measured 3–10× token and call overhead whenever
   `STARTER_TEAM` handed work across peers, with "never settled" after a peer handoff as the modal
   failure, requiring `AGENTBOX_TEAMMATE_HOPS=3` as a circuit breaker.
2. **Implicit self-copies (`Fork`, `src/host/tools.ts`, `src/host/fork-events.ts`) were built for
   short fan-out reads, not long-horizon execution:**
   - **Inverted tool placement:** `src/host/tool-roster.ts` keeps `SendToAgent` in `RESIDENT_TOOLS`
     while burying `Fork` behind `FindMcpTool` / `UseMcpTool` as `deferred`. Facing a multi-part
     directive, the front agent defaults either to blocking its own turn or to messaging a peer.
   - **Free-text handoff loss:** `Fork` accepts only `briefs: string[]`. When the parent rewrites a
     detailed user prompt from memory, subtle constraints, attached image paths, and off-limits
     files drop out—the exact capture distortion recorded in [docs/69](69-fidelity-and-evidence-root-causes.md).
   - **Fire-and-blind lifecycle:** Once `fork/*` starts, the parent has no primitive to send a
     mid-flight correction (`steer`) or stop one branch (`cancel`); `src/host/prompt.ts` explicitly
     tells the parent it has no tool to reach a running fork.
   - **Hard-refusal fence instead of consent bubbling:** `FORK_WITHHELD_TOOLS` strips external
     connectors and gated capabilities outright, and any gated action terminates with `fork.fenced`
     rather than routing approval to the parent's `Needs you` queue the way `src/host/delegated-consent.ts`
     already does for external engines.
   - **Shared working tree collisions:** Concurrent write forks inside one sandbox operate against
     the same `/home/box/work/<repo>` checkout, clobbering branches, uncommitted edits, and build
     artifacts.
   - **Zero visibility in the rebuilt UI:** `src/web/division-ui.ts` was wired only into the legacy
     `app-html.ts` thread picker (`▸ N forks`). None of `src/web/next-*.ts` renders `fork-events.ts`
     state—no inline progress chips in the reply bubble, no background summary strip above the
     composer once the front turn goes idle, and no right-pane inspector for the child session.
3. **External coding sessions (`Delegate` + ACP, `src/host/acp-delegate.ts`, [docs/81](81-delegate-session-acp.md))
   have session control without native conversation surfaces.** ACP sessions already prove idempotent
   `steer`, `cancel`, `pending-work` settlement, and `awaitDelegatedConsent` approval bubbling, but
   only for external CLI presets (`mcode`, `claude`, `opencode`, `pi`) and only behind raw job logs.

In short: long-running authority, consent routing, and readable session views were given only to
heavyweight permanent peers, while lightweight implicit forks were left deferred, unsteerable,
unisolated, fenced off from legitimate approvals, and invisible in `next-ui`.

## 2. Five architectural decisions

### 2.1 Explicit agents own durable roles; implicit worker sessions own task concurrency

- **Named agents (`AgentRegistry`)** represent durable **outcome owners** (for example, a single
  default lead agent per sandbox, or an explicitly created domain lead with its own memory, channel
  binding, and schedule). `CreateAgent` is invoked only when the person asks for a persistent new
  seat—never to split a single request into parallel threads.
- **Implicit worker sessions (`Fork` over `fork/<parent>-<stamp>-<n>`)** represent elastic
  **workstreams** under one agent's custody. When a person sends a compound directive ("verify and
  fix existing mobile flows, implement the remaining milestone items, and stay clear of PR #15"),
  the front agent acknowledges in seconds and spawns parallel background worker sessions without
  touching `AgentRegistry` or the sidebar roster.
- **`Fork` becomes a resident coordination primitive.** `src/host/tool-roster.ts` promotes `Fork`
  into `RESIDENT_TOOLS` while demoting lower-frequency entries so `ROSTER_BUDGET = 30` and every
  ceiling in `prompt-baseline.json` hold without regression.

### 2.2 Structured handoff envelopes: verbatim forwarded context + explicit boundary contracts

Free-text `brief: string` remains supported for backward compatibility, while structured worker
specs become the primary contract:

```ts
interface ForkWorkstreamSpec {
  title: string;              // Short human-readable label shown on inline chips
  scope: string;              // Exact responsibility and files/flows owned by this child
  do_not_touch?: string[];    // Branches, PRs, directories, or sibling scopes strictly off-limits
  done_when?: string;         // Concrete verification command or deliverable criterion
  cwd?: string;               // Target directory inside the sandbox
  mode?: "explore" | "execute";
  isolation?: "auto" | "worktree" | "shared";
}
```

When the host admits a background child turn, **the host itself prepends a read-only `Forwarded
Request` block** carrying the verbatim user message (and any uploaded sandbox file/image paths)
that opened the parent's `Work` root, followed by the parent's `scope`, `do_not_touch`, and
`done_when` contract. The child never relies on lossy second-hand paraphrasing, and the contract
fields are persisted in `fork-events.jsonl` (`ForkChild`) so both the person and crash recovery
can inspect exact boundaries.

### 2.3 Steerable, cancellable child sessions with upward consent bubbling

We bring `Fork` up to the session lifecycle already proven in [docs/81](81-delegate-session-acp.md)
while preserving every invariant of [docs/22](22-domain-model.md) and [docs/42](42-front-and-workers.md):

- **One front, one voice remains absolute.** Child sessions still withhold `AskUser`, `Tell`,
  `ShowUI`, `SendToAgent`, `CreateAgent`, `UpdateAgent`, `Forget`, `Goal`, `Orchestrate`, and
  recursive `Fork`. A child session never opens a side conversation with the person and never spawns
  unbounded grandchildren.
- **Parent-to-child `steer` and `cancel`.** `Fork` gains lifecycle actions keyed by `fork_id`:
  - `steer` enqueues a mid-run instruction into the active `fork/*` turn queue idempotently
    (`delivered` | `duplicate` | `settled`), allowing the front agent to relay user follow-ups
    ("check tablet layout too") without waiting for completion or starting a duplicate run.
  - `cancel` aborts the target `fork/*` turn, terminates its child background commands, and writes
    an explicit `aborted` / `fork.cancelled` terminal state to `pending-work.jsonl` and
    `fork-events.jsonl`.
- **Upward approval and blocker bubbling.** Inside one sandbox, confidential reach is uniform
  ([docs/22](22-domain-model.md) §3) and `PolicyGate` is the single consent gate. When a child
  session invokes a tool or MCP action that requires person approval or a missing secret, it no
  longer dies immediately with `fork.fenced`. Instead, reusing `approval-wait.ts` and
  `delegated-consent.ts`, the child enters `waiting` (`fork.waiting`) and attaches the approval
  request—badged with the child's `title`—to the parent conversation's `Needs you` surface.
  Granting resumes the child in place; denying or timing out returns a structured `blocked` result
  to the child so it can report cleanly to the parent.

### 2.4 Progressive disclosure in `next-ui`: inline chips, idle background bar, and contract drawer

In accordance with [docs/99](99-user-work.md) §6, child worker sessions are **Activity** inside a
parent's work—never top-level board cards and never sidebar agents. The rebuilt page
(`src/web/next-*.ts`) exposes them in two progressive layers:

1. **Default layer (inside the parent's conversation):**
   - **Inline worker pills beneath the spawning reply:** Each spawned child renders as a compact,
     clickable row inside the parent message bubble showing its `title`, live semantic verb
     (`src/host/activity-phrase.ts`), and state badge (`running`, `waiting` highlighted in amber
     when gated on `Needs you`, `done`, `stuck`, `cancelled`).
   - **Quiet active-background summary bar above the composer:** After the parent's own dispatch
     turn finishes, `chat.live` returns to idle so the person knows they can message the lead agent
     at any time for an immediate answer. While one or more child sessions (or delegated engines)
     remain active under that conversation, a single non-blocking status line sits above the
     composer summarizing active background streams and collapses automatically once all settle.
2. **Detail layer (one click into the right split pane, `src/web/next-screen-ui.ts`):**
   - Clicking any inline worker pill or background bar item opens a read-only **Worker Session
     Inspector** alongside `Desktop`, `Files`, and `Review` ([docs/115](115-conversation-interaction-polish.md))
     without leaving the main chat.
   - **Pinned collapsible Handoff Contract header** at the top displays the verbatim `Forwarded
     Request`, `Scope`, `Do not touch`, and `Done when`.
   - **Live execution stream** below renders the child's tool steps, file pills (clickable into
     `Review` / `Files`), and final handoff summary.
   - **Custody-preserving controls:** Posting directly to `fork/*` stays `409 fork-read-only`. The
     inspector header offers `[Stop workstream]` (direct cancel) and `[Guide via <agent>]` (prefills
     a targeted steering anchor in the main composer so all intent still flows through the single
     responsible lead agent).

### 2.5 Automatic Git worktree isolation and `explore` / `execute` model routing

To make concurrent repository work safe and affordable at scale:

- **Managed Git worktree per concurrent write child (`src/host/worktree-isolation.ts`):** When a
  child session runs in `execute` mode with `cwd` inside a Git repository inside the sandbox
  (`isolation: "auto"` or `"worktree"`), the host provisions an isolated worktree at
  `<workDir>/.worktrees/<fork-id>` on branch `worker/<fork-id>` before the child's first turn.
- **In-flight branch and sibling occupancy notice:** At spawn time, the host inspects active
  worktrees, unmerged local branches, and sibling `ForkChild` scopes on the same repository and
  appends a concise occupancy summary to the handoff header so parallel children stay clear of
  each other's branches and active PRs automatically.
- **Landing verification and safe teardown:** On child completion, `src/host/worktree-state.ts`
  checks uncommitted modifications and unpushed commits and attaches that status to the handoff
  report. Clean or explicitly discarded managed worktrees are pruned once the parent work closes;
  dirty worktrees with unmerged commits are never auto-deleted. (Amended 2026-12-03, INV-2644: nothing
  pruned a kept worktree when the parent work closed. One kept for a fork that stopped short is
  looked at after seven days instead — docs/32 §12.)
- **Two-tier model routing (`mode: "explore" | "execute"`):**
  - `explore` strips write/edit tools (`write_file`, `edit_file`, mutating connectors) and routes
    turns to the configured lightweight sub-agent model when set (falling back cleanly to the
    parent's model when unset).
  - `execute` inherits the parent's primary model and full sandbox toolset inside its isolated
    worktree.
  - `usage.jsonl` records `forkId`, `mode`, and resolved model per turn so task spend reports
    attribute fan-out cost accurately.

## 3. Delivery stages

Each stage under `INV-2602` is vertically sliced and independently verifiable:

1. **Stage 1 — Protocol, resident roster, verbatim handoff, steer/cancel, and consent bubbling
   (`INV-2603`):** Promote `Fork` to `RESIDENT_TOOLS` within `ROSTER_BUDGET = 30` and
   `prompt-baseline.json`; add structured handoff specs with host-injected `Forwarded Request`;
   implement parent `steer` and `cancel` over active `fork/*` sessions; route child `PolicyGate`
   approvals and secret waits upward to the parent's `Needs you` queue; prove the full loop in
   `src/host/fork-division-scenario.test.ts`.
2. **Stage 2 — Progressive disclosure in `next-ui` (`INV-2604`, blocked by `INV-2603`):** Stream
   live `ForkChild` snapshots and SSE deltas without ghost running states across reconnects; render
   inline worker pills in parent bubbles, the idle-turn active background bar above the composer,
   and the right-pane Worker Session Inspector with its collapsible Handoff Contract header; verify
   via `src/web/next-page-ui.test.ts` and `scripts/ui-shot.mjs`.
3. **Stage 3 — Automatic Git worktree isolation and `explore` / `execute` routing (`INV-2605`,
   blocked by `INV-2603`):** Provision and reconcile `<workDir>/.worktrees/<fork-id>` for repo
   write children, inject active branch/worktree occupancy summaries, wire `worktree-state.ts`
   into handoff completion, and add `explore` / `execute` tool + model routing with per-child usage
   accounting.

## 4. What this document refuses

- **Adding implicit child sessions to `AgentRegistry` or the sidebar agent list.** Sidebar seats
  belong exclusively to persistent agents a person chose to keep ([docs/92](92-web-ui.md)).
- **Creating top-level task cards per child fork.** A child session is an `Activity` under its
  parent's `Work` ([docs/99](99-user-work.md) §6), never an independent board card.
- **Letting child sessions speak directly to the person or open nested fork trees.** `AskUser` and
  recursive `Fork` stay withheld; every question or approval surfaces through the parent
  conversation's single voice ([docs/42](42-front-and-workers.md)).
- **Raising `ROSTER_BUDGET` or silently inflating every turn's prompt.** Promoting `Fork` to
  resident swaps an equal or larger budget out of the resident set so every agent's baseline turn
  cost stays within `prompt-baseline.json`.
- **Auto-deleting a worktree that still holds uncommitted edits or unmerged commits.** Safety of
  produced work outranks disk tidiness.
