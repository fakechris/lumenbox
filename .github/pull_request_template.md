Use the [design review principles](https://github.com/fakechris/lumenbox/blob/main/docs/132-design-principles.md).
Compare the result with the original request. Cover only the questions relevant to this change.

For host controls, link the proposal’s [five recovery answers](../docs/130-box-authority.md#recovery-belongs-in-the-requirement).
What could be removed? Which facts decide? What stays runnable? Show the refusal,
working control and recovery. Explain execution register changes and guarantee limits.

For Box permissions, link the [current authority spec](https://github.com/fakechris/lumenbox/blob/main/docs/130-box-authority.md)
and the revision used in the proposal. Which resource does the host control? Show a
working path with a different tool, a refusal with changed authority, and recovery.
Identify any conflicting historical requirement and its disposition.

## What was wrong

<!-- For host controls, compare with the original request and prior acceptance (AGENTS.md).
     Link the decision evidence. Which old path must still work, which action must still be
     refused, and which host observations distinguish them? Account for each displaced criterion.
     For a new hard decision, include the counterexample check and its limits. -->

## What changed

## How it was verified

<!-- Which user outcome did you verify? Include the working path, relevant failure and recovery,
     and what you tested together with main. Link existing evidence instead of copying it. -->

## What was not verified

## Release note

<!-- A change to what a user runs adds docs/releases/next/<short-slug>.md: "section: <name>", then
     the line a user reads; or "section: none" and one line saying why there is nothing to read.
     Never edit docs/releases/v<next>.md. Check: node scripts/release-notes.mjs --pr-check origin/main -->

- [ ] `docs/releases/next/<slug>.md` added (or `section: none` with the reason)

## If this changes the prompt or a tool's description

<!-- Delete this section if it does not: src/host/prompt.ts, a tool's name, description or input
     schema, a skill's description — anything a model is sent.

     Run the two versions on the same tasks (docs/100-evaluation.md, "Comparing two versions"):

       npm run eval -- plan --compare origin/main HEAD    # what it will cost; makes no call
       npm run eval -- --compare origin/main HEAD

     Commit the page it writes (docs/evals/COMPARE-<date>-<base>-<candidate>.md), link it here and
     copy its gate line. If the gate is red, say why the change should go in anyway. If you did
     not run it, say so in "What was not verified". Nothing in CI checks this; a reviewer reads it. -->

Comparison:
Gate:

## If this changes compaction or a conversation's handoff

<!-- Delete this section if it does not: src/host/compaction.ts, summary-input.ts, summary-carry.ts,
     context-steward.ts, conversation-rollover.ts, or how a summary or handoff reaches the request.

     npm test already holds the line on the machinery: src/evals/fidelity.test.ts fails when a
     planted fact stops reaching the model. What a real model keeps is measured, not gated
     (docs/100-evaluation.md, "Compaction fidelity"):

       npm run eval -- fidelity plan --compare origin/main HEAD    # what it will cost; makes no call
       npm run eval -- fidelity --compare origin/main HEAD

     Commit the page it writes (docs/evals/FIDELITY-COMPARE-<date>-<base>-<candidate>.md) and link it
     here. If you did not run it, say so in "What was not verified". -->

Fidelity comparison:
