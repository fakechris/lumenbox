## What was wrong

## What changed

## How it was verified

<!-- The commands you ran and what they printed. -->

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
