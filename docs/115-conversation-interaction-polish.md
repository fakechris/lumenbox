<!-- doc: 115-conversation-interaction-polish
     title: Conversation interaction polish: inline decisions, queue-first composer, and focused review
     family: decision
     status: current
     updated: 2026-11-30
-->
# Conversation interaction polish: inline decisions, queue-first composer, and focused review

Decided with Chris on 2026-11-30, building on the rebuilt page ([docs/92](92-web-ui.md)), the
user-work contract ([docs/99](99-user-work.md)), and the conversation-convention fixes that
landed through 0.4.19 (`INV-2383`–`INV-2386`, `INV-2394`, `INV-2421`, `INV-2422`, `INV-2497`).
Tracked as `INV-2545` (Phase 1), `INV-2546` (Phase 2), and `INV-2547` (Phase 3) under `INV-1821`.

## 1. What still felt off in daily use

Even after moving waiting cards next to the composer, leaving one-line consent receipts, and
adding `Send now`, six everyday moments still created friction:

1. **The composer stayed silent about queuing while an agent worked.** `Enter` already queued a
   message and `⌘+Enter` (`Ctrl+Enter`) already interrupted the current step (`INV-2497`), yet
   the box always read "Message <agent>…". A person hesitates before typing while an agent is
   busy because they cannot tell whether pressing `Enter` will derail the running task.
2. **Tool approvals laid out four equal buttons detached from the step.** A consent card listed
   *Allow once*, *Allow for this session*, *Always allow* and *Deny* in one flat row inside the
   dock, separated from the live step that triggered it.
3. **Long user messages swallowed the viewport.** Pasting a handoff note, error log or spec
   rendered verbatim at full height, pushing the agent's reply off-screen.
4. **A permanent waiting bar above the composer competed with the thread.** Even folded to 200 px,
   a dedicated dock box claims a quarter of the window whenever anything waits, while multi-item
   questions inside an agent's message remain detached from the prose that explained each option.
5. **Expired waits ended in a dead line.** When a question, approval or local-machine pairing
   request timed out while the person was away, the page left static text with no one-click
   recovery.
6. **Reviewing code changes meant leaving the conversation.** The side pane offered the sandbox
   desktop and raw files, not a structured summary-and-diff view for delivered changes.

## 2. Four decisions that govern the redesign

1. **Keep one conversation per agent.** We do not split one agent into a multi-session project
   tree yet. People remember whom they asked ([docs/92](92-web-ui.md)). Instead, the sidebar
   makes each agent's current blocker and active deliverables clearer, and surfaces top pending
   decisions inline above the roster.
2. **Inline in the thread + a single-line top pill opening a focused decision popover.**
   - Tool approvals appear directly beneath the active step at the tail of the conversation and
     collapse into a single-line receipt once answered (`INV-2385`).
   - Multi-item decisions asked inside an agent's prose stay anchored in that message bubble
     (`Needs you` → strike through each item as it is settled → `Addressed`).
   - Replacing the permanent waiting box, a compact top pill (`N needs you`) opens a centered
     focused decision card (`1/N` pager, `Replying to` composer binding, and one-click `Retry`
     when a wait expires).
   - The pill is the sidebar's list read for one agent and one conversation, not a second count
     (`INV-1627`, `INV-2871`): its entries are the work that waits here, the cards held for a
     secret, and then every other item `Needs you` lists for this agent here — a consent on its
     own card, a question, a draft or a routine that is not running on the row the Inbox draws
     for it. An item is one entry however many of those would stand for it, so the pill and the
     sidebar cannot say 1 and 2 about the same agent. An item about a message lands on it; one
     taller than the view is shown from its end, where it asks, with the button that answers.
3. **Queue by default on `Enter`; interrupt explicitly on `⌘+Enter` (`Ctrl+Enter`).** Pressing
   `Enter` while an agent works must never accidentally disrupt a long-running task. The
   composer says both actions plainly while the agent is busy.
4. **Three incremental phases, each independently shippable.**

## 3. Stage plan

### Phase 1 — Composer clarity, split-button inline approvals, and reading signal (`INV-2545`)

- **Queue-first running composer**: While `chat.live` is active, the composer placeholder names
  both actions ("Press Enter to queue next, or ⌘↵ to guide <agent> now" / "输入下一项按 Enter
  排队，或按 ⌘↵ 立即插队引导 <agent>"). Empty box keeps the Stop button (`■`); typing shows the
  queue/send action with the interrupt shortcut hint.
- **Split-button tool approvals inline at the active step**: Consent cards (`approvalCard` and
  `localCard` `run` kind) replace four flat buttons with a primary split button
  `[Allow once | ⌄]` (chevron reveals *Allow for this session* and *Always allow*, including
  exact vs. prefix rules for local commands) beside `[Deny]`. Pending tool approvals render
  inline at the end of the thread next to the live step, and settle into the existing one-line
  `consentLine` receipt.
- **Auto-folded long user messages & live intent shimmer**: User bubbles exceeding 8 lines or
  500 characters fold to a capped height with a fade mask and a `Read more` / `Show less` toggle
  whose open state survives redraws. The live working bar adds a subtle shimmer on the active
  intent phrase.

### Phase 2 — Inline multi-item checkpoints, focused decision popover, and retryable expiry (`INV-2546`)

- Replace the fixed waiting dock with a one-line top pill (`N needs you`) that opens a centered
  focused decision popover (`1/N` paging, `Esc` dismiss, `Replying to` composer binding).
- Draw a checklist in an agent's message with the marks the agent wrote. The first version also put a
  `Needs you` / `Addressed` badge above it; that is withdrawn (`INV-2565`, 2026-12-21), because
  nothing records which work a line is about. What waits on a person is in `Needs you` alone.
- Give expired questions, approvals and pairing requests a primary `Retry` action and fold
  `Remind me later` under a secondary `[Refuse | ⌄]` split button.
- Show top 1–3 pending decision titles and `Snoozed · Resolved today` counts inline at the top of
  the sidebar, with specific blocker wording on each agent row.

### Phase 3 — Entity pills and structured Review pane (`INV-2547`)

- Render repository PR/issue references (`owner/repo#123`, `PR #123`, `INV-xxxx`) and delivered
  change artifacts as clickable entity pills in agent messages.
- Add a `Review` tab beside `Desktop` and `Files` in the right pane (`next-screen-ui.ts`),
  reusing `src/web/line-diff.ts` and delivery reports to show change intent, logical walkthrough
  parts, and collapsible file diffs in place.
