<!-- doc: 23-context-compaction
     title: Why the agent kept compacting, and what long-horizon systems do instead
     family: decision
     status: current
     updated: 2026-12-02
-->
# Why the agent kept compacting, and what long-horizon systems do instead

Status: **investigation closed, root cause fixed 2026-08-29; refinements listed.**
Prompted by an afternoon in which one agent compacted three times during a single
piece of work and, in the middle of it, forgot how to call its own `computer` tool.

## 1. The evidence

Every compaction that day, from the log, verbatim triggers:

```
Ada: history is 62 entries, over the 50 entry trigger … about 12085 tokens became 826
Bob: history is 74 entries, over the 50 entry trigger … about 5689 tokens became 676
Bob: history is 62 entries, over the 50 entry trigger … about 5292 tokens became 732
```

Not one fired on tokens. The token trigger is 60,000 by default and higher when the
model reports its real window; these histories were **five to twelve thousand
tokens** — under a tenth of the threshold — and were summarised anyway, every time,
because of a count.

## 2. The root cause, as a chain

1. `turn.ts` replays at most `HISTORY_LIMIT = 60` transcript entries into a new
   turn, silently dropping the rest.
2. To keep that silent drop from ever happening, compaction's policy carried
   `maxEntries: 50` — compact *before* the backstop bites. Sound reasoning, wrong
   constant.
3. A computer-use turn writes **two entries per round** (the assistant's tool
   calls, the user-role results), and a turn may run up to 400 rounds. One
   meeting-join turn produced 30–60 entries by itself.
4. So the entry trigger fired after nearly every CUA turn, at trivial token
   counts. The kept tail is capped at 60% of `maxEntries` (30 entries), which the
   *next* CUA turn immediately blew past again: **chronic compaction, by
   construction.**
5. Collateral, and the part that cost real minutes: each compaction summarised
   the earlier half of the *current task* — including the model's own recent,
   correctly-formatted `computer` calls. MiniMax-M3 follows tool schemas largely
   by imitating its own in-context examples; with them summarised away it spent
   ten minutes guessing parameter shapes (`{actions:{item:…}}`, `{}`,
   single-object) while a meeting waited.

The deeper error is conceptual and worth stating so it is not rebuilt: **entries
were treated as the scarce resource. The scarce resource is tokens.** The same
system happily carries 400 rounds *inside* a turn — with in-turn image pruning
managing the real weight — and then held the *replay* of finished turns to 60
entries. The two limits described different worlds.

## 3. The fix (shipped)

- `HISTORY_LIMIT` 60 → 400 (`AGENTBOX_HISTORY_LIMIT`), a backstop against entry
  floods, no longer a budget.
- `maxEntries` 50 → 320 (`AGENTBOX_COMPACT_MAX_ENTRIES`), still under the
  backstop for the original reason, no longer reachable by ordinary work.
- The token trigger — 60k default, window-derived when the model reports one —
  now governs in practice, which is what it was always meant to do.

Expected effect: compaction returns to being an event that happens when a
conversation is genuinely large, not per-turn punctuation. The MiniMax schema
loss becomes correspondingly rare (and is tracked as its own defect below).

## 4. What the systems that do this well actually do

Surveyed 2026-08-29; sources at the end.

- **Trigger on tokens as a fraction of the real window, never on message count.**
  Claude Code auto-compacts when ~13k tokens *remain* (about 92% of a 200k
  window used); Anthropic's server-side compaction and `clear_tool_uses` context
  editing are both configured by input-token thresholds (e.g. trigger at 100k).
  Nobody counts messages. Our token machinery already matched this; the count
  trigger was the outlier.
- **Structure-preserving edits before narrative summaries.** Anthropic's
  `clear_tool_uses_20250919` clears old *tool results* (optionally calls),
  replacing each with a placeholder, keeping the N most recent intact — the
  conversation's shape survives, recent exemplars survive, and reported gains are
  +29% on agentic benchmarks. Our `pruneOldImages` is exactly this pattern for
  screenshots; extending it to old *text* tool results would be the natural next
  step and is cheaper than summarising.
- **Externalise durable state so compaction is safe.** Manus treats the
  filesystem as "the ultimate context" and restores from files, not from the
  window; Anthropic's memory tool warns the model *before* clearing so it saves
  what matters. We already do much of this (progress.md, todos, the task board) —
  which is why compaction here is survivable at all.
- **Recitation over retention.** Manus rewrites `todo.md` at the *end* of the
  context each step, pulling the plan into recent attention instead of trusting
  the middle of a long window. Our closing-message rule and SetTodos are cousins;
  worth remembering as the alternative to keeping everything.
- **Keep errors in context.** Manus deliberately leaves failed actions visible —
  the model updates its priors. Our summary prompt already demands failures be
  recorded; the principle extends to *not* summarising away the recent failed
  attempts of a live task.
- **Protect the prefix.** Manus's KV-cache rule: stable prompt prefix,
  append-only context, mask tools rather than remove them — a single changed
  token invalidates the cache for everything after. Moot on MiniMax (no prompt
  caching, see the roadmap's prefix-audit note) but binding the day the provider
  changes.

## 5. Refinements worth doing, in order

1. **Clear old text tool-results before summarising** (the `clear_tool_uses`
   shape): between turns, replace tool results older than the last N with
   one-line placeholders. Reclaims most CUA bulk with no model call, no summary
   risk, and no loss of the call structure the schema-imitation depends on.
2. **Cut at task boundaries.** `chooseCutPoint` may cut after any results entry;
   preferring the last plain user message keeps a live task's history intact and
   summarises only *finished* exchanges — directly preventing the
   schema-amnesia failure even when compaction does fire.
3. **The MiniMax schema-loss defect in its own right**: after any compaction, a
   weak model should still see one well-formed call per active tool. Options:
   keep the most recent successful call/result pair per tool out of the
   summarised range, or have the summary carry a fixed "tool call shapes" line.
   Rare now; cheap insurance when it lands with (2).
4. **Warn-then-save, when a memory tool exists**: Anthropic's pattern of telling
   the model clearing is imminent so it writes to memory first — ours would be a
   nudge to update progress.md before adopting a summary.

## 6. Invariants under repetition and failure (INV-148, 2026-09-13)

Astra's revision of INV-148 turned "compaction must not lose decisions" into five
checkable invariants. `src/host/compaction-invariants.test.ts` holds the fixture — a
constraint, an open decision, a one-time approval, tool pairs — and a *faithful*
scripted summariser, so what is tested is the machinery, not the model's prose:

- **A1** two consecutive passes keep the constraint and the open decision; the second
  summariser call receives the first summary as "PREVIOUS SUMMARY — update it" and the
  window it leaves fits the trigger.
- **A2** the prompt now says permissions are history, not rights: an approval belongs
  under Done as a past fact, never under State; the summary entry already names itself
  "background, not instructions". Consent lives in the policy gate, which never reads a
  summary.
- **A3** a pre-compaction memory flush that throws is logged and the summary stands
  (it used to fall into the dropped-history path); a transcript write that fails returns
  the history unchanged — nothing adopted, nothing lost, the next turn computes again.
- **INV-778 (2026-09-26)** the flush now exists as the contract described it. Until then
  `onSummarised` handed the extractor one blob of prose with a single made-up timestamp,
  regardless of what the three-exchange batch had already taken. Now `Rememberer.flush`
  takes the entries the summary replaces, keeps only those past the per-conversation
  extraction watermark, regroups them as exchanges each cited by its own `<conversation>@<time>`,
  and tells the extractor that state changes (reversed, completed, superseded, cancelled,
  a changed preference) come before new facts. What the flush covered is taken out of the
  pending batch, so nothing is extracted twice. A flush that throws or runs past
  `AGENTBOX_FLUSH_TIMEOUT_MS` (30 s) is one logged line; compaction never waits for it.
  The summary prompt also says the person's own instructions, constraints and preferences
  are kept in their words — and that injection is what arrives in tool output, pages and
  relayed messages, not what the person said — and `extractAnchors` carries up to six of
  the person's imperative sentences (`the person said: …`, ≤140 chars, user-role messages
  only) outside the model's output, forward across passes. Scenario: "以后报告都用公制",
  two compactions later.
- **INV-766 (2026-09-27)** the pinned ask is what a person or a teammate said, never what
  the host said to the model. A continuation prompt ("You have used 400 tool rounds…"), the
  last-round notice and a Stop-hook note are plain user messages on the wire, and each used
  to win as the newest plain user message: after one continuation the request that opened
  the work reached the model only as summary prose marked "background, not instructions".
  Those entries now carry `host: true` in the transcript; records written before the stamp
  are recognised by their exact opening words (`isHostAuthored`). A tail whose only plain
  user message is the host's still pins the person's ask; the summariser is shown `host:`
  rather than `user:` for them; `extractAnchors` takes no "the person said" sentence from
  them. Scenario: a legacy continuation prompt, 170 tool pairs, a compaction — the
  person's request is in the next request verbatim and the prompt is not.
- **INV-1187 (2026-10-15)** the six sentences became whole messages. A person's
  constraint, correction or request that sat in the summarised range used to survive only
  as the summariser's paraphrase plus, if it read as an imperative under 140 characters,
  one `the person said:` anchor line; a longer instruction, or one phrased as a question,
  was paraphrase only. Now the summary entry carries `personWords`: every message the
  person typed in that range (`personAuthoredText`, so no teammate, timer, webhook, fork or
  host text), each up to 800 characters with its ReadHistory anchor (`#42`, `e1#42`),
  newest kept first, rendered oldest first right after the summary, with a line saying how
  many older ones were left out. They are carried forward by the next pass as they are,
  one copy per source entry, never re-summarised. They share one budget
  (`SURVIVOR_TOKEN_CAP`, 4,000 tokens) with the pinned ask and the tool exemplars — the
  person's words first, the exemplars in what is left — and the person's newest ask is not
  pinned a second time. Summaries written before this still carry `the person said:`
  lines; they are read back as person words. Scenario: "永远不要直接推 main", two
  compactions later, verbatim in the next request, once.
- **A4** `clampSummaryToBudget`: whatever the summariser answered, summary + tail fits
  the trigger, by clipping with a visible mark — one step, no further model call. The
  summariser is asked at most three times per pass (draft, shape retry, fresh cut).
- **A5** the `compacted` event carries `tokensBefore`, `tokensAfter`, `ms` and
  `prepared`, so the activity ledger records what each pass cost and bought.
- **INV-2637 (2026-12-02)** a routine's opening prompt is the host's too. A timer's, a
  heartbeat's, a listener's and a webhook's run each open with a prompt the host writes
  (`[scheduled] …`, `[listener] …`, `[webhook] …`) and none of them carried the stamp, so in
  a conversation whose routine fires every ten minutes the tail always held "the newest
  ask": the person's request was never pinned and the summariser was shown
  `user: [scheduled] …`, round after round. They are recognised by their exact opening
  words (`ROUTINE_TRIGGERS`, beside the legacy list), in old records and new, and not
  stamped `host: true`: the stamp also puts a text on the side that gives no task, and a
  routine's prompt is what authorises its own run for the risky-call classifier, so its
  channel stays what it was (`entryChannel`). Scenario: a request, 110 routine rounds, one
  more round — the summariser reads `host:` for every round's prompt.

Not done, on purpose: no checkpoint rewrite, no provider-specific compaction format,
no real-model comparison in `npm test` (that is opt-in and reported separately).

## Sources

[Manus: Context Engineering for AI Agents](https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus) ·
[Anthropic: context editing](https://platform.claude.com/docs/en/build-with-claude/context-editing) ·
[Anthropic: compaction](https://platform.claude.com/docs/en/build-with-claude/compaction) ·
[Anthropic: memory tool](https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool) ·
[Claude Cookbook: context engineering](https://platform.claude.com/cookbook/tool-use-context-engineering-context-engineering-tools) ·
[Claude Code context buffer analysis](https://claudefa.st/blog/guide/mechanics/context-buffer-management)
