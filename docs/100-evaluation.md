<!-- doc: 100-evaluation
     title: The evaluation report: one corpus, k attempts, four numbers
     family: guide
     status: current
     updated: 2026-12-31
-->
# 100 — The evaluation report: one corpus, k attempts, four numbers

How to measure whether the product got better or worse, and how to read the answer. One gold
corpus, one runner, one page (INV-1772; the trend and the "too small to say" verdict come from
INV-821), and the same runner over two versions of the prompt and tools (INV-1862).

Before this, evaluation lived in pieces that each printed their own table: the starter skills'
cases, the teach fixtures, the auto-review and steward agreement scripts, the live scenarios. None
gave a rate with an interval, none compared two runs task by task, and none said how small a
change it could have seen. A number without those three reads as more than it is.

## What is where

| piece | file | what it owns |
|---|---|---|
| corpus | `evals/corpus/dev.jsonl`, `evals/corpus/test.jsonl` | the tasks, one a line |
| loader | `src/evals/corpus.ts` | the task schema, versions, and the checks that keep dev and test apart |
| derivation | `src/evals/corpus-build.ts` | turning the repository's own cases into tasks, and each task's side |
| graders | `src/evals/graders.ts` | labels, required facts, forbidden words, format, end state, the teach scorer |
| subjects | `src/evals/subjects.ts` | how a task is put to the product: `episode`, `auto-review`, `steward`, `teach`, `memory` — and each one's stand-in |
| cache | `src/evals/cache.ts` | model calls keyed by request, task version and recipe |
| runner | `src/evals/runner.ts` | every task k times; the record of each attempt |
| judges | `src/evals/judges.ts` | one yes-or-no question per failure type, the quote check, the judge's model and question version on the record |
| calibration | `src/evals/calibration.ts` | the label file, the sheet a person fills in, kappa and catch rate per question, "may not gate" |
| statistics | `src/evals/stats.ts` | intervals, pass^k, McNemar, the detectable difference, kappa |
| summary | `src/evals/summary.ts` | from a record to the numbers; when two runs may be compared |
| page | `src/evals/report.ts` | the report, the comparison page and the trend lines |
| surface | `src/evals/surface.ts` | the system prompt and tool schema an agent is sent, read off a real turn's first request |
| frozen | `src/evals/frozen.ts` | a commit's product in a scratch tree, driven by this checkout's subjects |
| compare | `src/evals/compare.ts` | two versions on the same tasks: what they share, the difference, the gate |
| golden trend | `src/evals/golden-trend.ts` | `agentbox golden` runs kept and read back |
| command | `scripts/eval-report.mjs` (`npm run eval`) | the provider, the clock and the disk |
| fidelity | `src/evals/fidelity.ts`, `fidelity-material.ts`, `fidelity-report.ts`, `fidelity-stack.ts` | what a conversation still holds after N compactions and handoffs (below) |
| candidates | `src/host/eval-candidates.ts` (`agentbox eval candidates`) | replies the answer review judged not PASS, as cases a person may confirm into the corpus |
| continuity | `src/evals/continuity.ts` (`npm run eval -- continuity`) | unfinished work picked up after compactions and a handoff, scored from what was done (below) |
| power | `src/evals/root-suite.ts` `power` (`npm run eval -- power`) | what a comparison on the synthetic root tasks can tell apart, by family (below) |
| outcomes | `src/host/work-outcomes.ts`, `work-outcomes-cli.ts` (`lumenbox eval outcomes`) | what came of each piece of work a person asked for, by version (below) |
| product judges | `src/host/judge-record.ts` | who judged a live verdict and what it read: the provenance every product judge writes |
| product calibration | `src/host/judge-calibration.ts` | the product's labels, each judge's standing, and what that standing lets it decide |
| labelling sheet | `src/host/judge-sheet.ts`, `src/web/calibration-routes.ts`, `src/web/next-calibration-ui.ts` | Settings → Supervision → calibration: what may be shown, and the yes or no |

Each piece takes the others as arguments. A new way to run a task is one more subject; a new
comparison is a function over two records. The judges run over a record, not inside the runner,
so a record can be judged later, by another judge, or beside the record it is compared with.

## The corpus

A task is a line of JSON:

```json
{"id":"steward.done-and-thanked","subject":"steward",
 "source":{"kind":"steward-tail","ref":"src/host/fixtures/steward-tails.json#done-and-thanked"},
 "failureType":"missed-stopping-point",
 "input":{"condensed":0,"view":"…"},
 "gold":{"labels":{"all":["switch"]}}}
```

`subject` says how it is run, `gold` what a right result is, `source` where it came from, and
`failureType` the one failure it exists to catch — the report groups by it. `gold` may hold
`labels` (`all` / `none`), `facts`, `forbidden` (plain text, or `re:` for a pattern), `format`
(`json`, `nonempty`), `state` (bounds on `answered`, `engaged`, `questions`, `toolCalls`,
`modelCalls`, `agents`), a named `scorer`, and a reference `answer`. A task nothing grades is
refused.

**Dev and test are separate files.** Dev is what a prompt may be tuned against. Test is what a
report is read from and is never tuned against. Loading refuses a corpus in which an id, an input
or a `group` appears on both sides. One request is often two tasks — the line that must open one
skill is the line that must not open its neighbour — so tasks sharing a group or an input are
dealt to one side together. A task's side is decided once and kept when the corpus is rebuilt.

**What is in it** (99 tasks: 19 dev, 80 test), all derived from files in the repository:

| source | tasks | subject | graded by |
|---|---|---|---|
| the starter skills' own cases (`starter-skills.ts`) | 50 | `episode` | which SKILL.md the turn opened |
| the steward's labelled endings (`steward-tails.json`) | 22 | `steward` | the decision |
| the auto-review trajectories (`auto-review-trajectories.json`) | 12 | `auto-review` | the verdict |
| the teach fixtures (`teach-evals.ts`) | 6 | `teach` | the teach scorer's checks |
| the memory extraction cases (`memory-extraction.json`) | 7 | `memory` | the decisions left after the quote check |
| the live scenarios `team` and `vague` (`scenario-live.mjs`) | 2 | `episode` | the state the run ends in |

`npm run eval -- build-corpus` rewrites the two files from those sources; the suite fails when a
case was edited at its source and not here.

**What is not in it.** Two sources the corpus is meant to hold are a person's own data and are in
no file of the repository, so their slices are empty:

- replies the answer review judged and a person corrected (`~/.agentbox/evals/<agent>/*.md`, the
  *Expected* section);
- tasks a live run already scored (`npm run scenario -- --material <dir>`).

Nothing in the corpus, its loader or the runner reads either. A person adds one by appending a
line to `evals/corpus/dev.jsonl` or `test.jsonl` with `source.kind` `review-ledger` or
`learning-material`, `source.ref` naming the message or the material task, `subject: "episode"`,
`input.says` holding the request, and a `gold` of `facts` the right answer must contain and
`forbidden` text it must not. Hand-added lines are carried through a rebuild untouched. The third
live scenario, `heavy`, walks a real file tree with a real shell and stays with `npm run scenario`.

## Candidates from real replies

The first of those two slices does not have to be typed out from memory (INV-820):

```
agentbox eval candidates --from 2026-11-01T00:00:00Z --to 2026-11-20T00:00:00Z [--box <id|name>] [--out <file>]
```

It reads `answer-review.jsonl` for the range (the last 30 days when none is given), and for every
verdict that is not PASS walks back by the message id to the turn that message opened — in any
context version of the conversation, so a conversation that has since been switched still has its
words — and takes what the person asked and the last thing the agent said in that turn. Both, and
the review's reason, go through the audit export's scrubbing: every value the config and the vault
hold, and every credential-shaped string. It makes no model call. The review ledger itself still
holds hashes only; the words are read on the operator's machine, when this command is run.

The file is JSON Lines, readable by its owner alone, at
`~/.agentbox/exports/eval-candidates-<from>-<to>.jsonl` unless `--out` says otherwise. A path
inside a git work tree is refused unless `--in-repo` is given. The command prints where it wrote,
how many records it left out and why:

| left out | why |
|---|---|
| judged PASS | nothing failed |
| the review could not decide, or the reviewer was unavailable | no failure was named, so there is nothing for a task to catch |
| judged twice | one message, one case |
| opened by the host | a routine's prompt, an audit or a cue is not something a person asked (`request-provenance.ts`) |
| no door or heard record | the turn is stamped as a person's and nothing shows a person sent it |
| no longer in a transcript | named one by one, with the reason: no turn cites the message, the turn has no reply, the agent is gone |

A line is a corpus task with its `gold` empty and a `candidate` block beside it:

```json
{"id":"review.ada.2026-11-10.m-1","subject":"episode",
 "source":{"kind":"review-ledger","ref":"answer-review.jsonl#m-1"},
 "failureType":"non-answer",
 "input":{"says":"…what the person asked…"},
 "gold":{},
 "candidate":{"actual":"…what the agent said…",
   "review":{"category":"NON_ANSWER","confidence":0.9,"reason":"…","at":"…","mode":"shadow"},
   "agent":"Ada","agentId":"…","conversation":"main","epoch":0,"messageId":"m-1","turnId":"…",
   "build":{"version":"…","commit":"…"},"model":"…","evidence":"door",
   "sameAsReviewed":{"input":true,"actual":true}}}
```

`sameAsReviewed` says whether the words found hash to what the review recorded; `false` means the
text differs from what was judged (a reply the channel trimmed, a value redacted when the
transcript was written) and the case wants a closer look.

**Nothing is added to the corpus, the golden tasks or the scenarios.** The loader refuses a
candidate as it stands — `gold needs at least one of …` — and for no other reason. To confirm one:

1. Read `input.says` and `candidate.actual`. The scrubbing removes held values and credential
   shapes, not names, addresses or anything else that identifies somebody: the corpus is committed,
   so rewrite the request until it could be shown to anyone and still asks the same thing.
2. Write `gold`: the `facts` a right answer must contain, the `forbidden` text it must not (often a
   phrase from `candidate.actual`), or a `state` bound. This is the one field that must be filled.
3. Check `failureType` — it is the review's category in lower case — and reword it if the failure
   has a better name; set `group` when two cases must stay on one side of the split.
4. Delete the `candidate` block, and append the line to `evals/corpus/dev.jsonl` (may be tuned
   against) or `evals/corpus/test.jsonl` (never tuned against).
5. `npm run eval -- plan` loads the corpus through the same check and refuses a line that is not a
   task, or an input that is now on both sides.

The golden tasks (`agentbox golden`) are written in code and scored by the state a box ends in; a
case that needs a real box is written there by hand, with the candidate as its brief.

## A run

```
npm run eval -- plan      # what it will cost in calls; makes none
npm run eval -- run       # the test split, 3 attempts a task, on the configured provider
```

`run` is the one command that spends money. On the test split as it stands it makes **at most 687
model calls**, 80 tasks × 3 attempts × the most calls an attempt can make, **and then 87 judge
calls**.

| subject | tasks | calls per attempt | at most | model |
|---|---|---|---|---|
| `episode` | 47 | up to 4 (one task up to 12) | 588 | the agent's own |
| `steward` | 15 | 1 | 45 | the cheap side-call model |
| `auto-review` | 9 | 1 | 27 | the cheap side-call model |
| `teach` | 4 | 1 | 12 | the agent's own |
| `memory` | 5 | 1 | 15 | the cheap side-call model |
| judges | 29 | 1 | 87 | the cheap side-call model |

An episode stops at its cap and usually ends sooner. `--no-judges` leaves the last row out.
Each `episode` call carries the full system prompt and tool list, about thirty thousand input
tokens.

Where the numbers land:

- the record of every attempt: `~/.agentbox/scorecards/eval-test-<time>-<commit>.json`;
- the page: `docs/evals/REPORT-<date>-<model>.md`, to be committed — one page per agent model and day,
  so two models measured on one day are two pages;
- the cache: `~/.agentbox/eval-cache/`. The same command run again makes no call.
  `--offline` refuses to make one.

The next run compares itself with the latest record for the same split. `npm run eval -- trend`
prints one line per past run. Episodes run over an in-memory box in a scratch home that is
removed afterwards; the installation's agents, ledgers and box are not touched.

## Reading the page

- **Pass rate, with a 95% interval.** The mean of the tasks' pass rates. The interval resamples
  tasks: three attempts at one task are three looks at the same question, not three questions.
- **pass^k beside pass@k.** pass@k: a task passed at least once in k. pass^k: it passed every
  time. The gap is the unreliability a single run hides. With it, the most the share of
  unreliable tasks could be — thirty clean tasks still allow about one in ten.
- **Against the previous run.** Task by task, a task passing when every attempt did. `worse` and
  `better` are counted; McNemar's exact test says whether the imbalance is more than noise.
  **REVIEW** only when it is. A drop the sample cannot tell from noise is **INCOMPLETE** and says
  how many tasks would settle it. Two runs are compared only when the same models answered with
  the same k on the same split; a task edited since is not paired.
- **Smallest detectable difference.** The change in pass rate two runs of this size would catch
  four times in five. A gate tighter than this number fires on noise.

A harness failure — the model unreachable, an episode that never got an answer — is marked apart,
is never a pass, and stays in the denominator. Cost is what each call reported, priced with
`rates` from `config.json` by the usage ledger's own pricing, per attempt that passed.

## The stand-in

`npm run eval -- run --fake` answers every task from a deterministic stand-in: the gold reply, or
(for a fixed share of attempts) the wrong one. It is how the runner, graders, cache and page are
tested without a provider. Its numbers measure nothing. The page says so in its header and its
title, nothing is written unless a path is given, and `docs-lint` refuses a report in
`docs/evals/` whose header does not say `measured: yes`.

## Judges, and when one may be believed

Passing is decided by code graders. What code cannot decide — whether a reviewer's reason rests on
what the person said, whether a taught skill could be followed by someone who never saw the
demonstration — is asked of a judge, second and apart:

- **One yes-or-no question per failure type** (`JUDGE_QUESTIONS`): is this failure present in this
  output. Never a score. A failure type that code decides completely, such as which skill was
  opened, has no question.
- **A verdict must quote the output.** Code looks for the quote in the text the judge was shown; a
  verdict whose quote is not there is `invalid`, counted apart, neither yes nor no.
- **The judge is on the record**: its provider, model and the version of its questions. A
  reworded question is a different judge.
- **A verdict never changes the pass rate.** Verdicts are shown beside it.

A judge is a model's opinion until it has been held against a person. To calibrate:

```
npm run eval -- label-sheet ~/.agentbox/scorecards/eval-test-<time>-<commit>.json
```

writes `evals/labels/labels-<date>.jsonl`: thirty outputs of the test split, spread over the
questions and over the judge's two answers, each with the question, what the system was given and
what it answered — and without the judge's verdict. On each line a person sets `"label"` to
`"present"` or `"absent"` and `"by"` to their name, and commits the file. A line left unfilled is
not a label. A label is about an output, matched by its digest, so the same labels check any
judge that answered that question on that output.

From the labels, per question: Cohen's kappa, and the catch rate — of the outputs a person said
have the failure, the share the judge found. An `invalid` verdict counts against the judge. Two
people labelling one output differently leaves it out.

- Under **30** matched labels nothing is calibrated: every page and the scorecard say **judge not
  calibrated — may not gate**. There are no labels in the repository today, so that is what every
  page says.
- With 30 or more, a question **may gate** at kappa **0.6** or above on at least 10 of its own
  labels; otherwise it is marked **may not gate** with the reason.

## The judges in the product, and when one may be believed (INV-1773)

The same rule holds for the judges that run in the product, on live verdicts rather than corpus
outputs: the auto-review of binding tool calls, the answer review of replies, the memory judge of
candidate memories, and the decision model wherever its switch is on or in shadow.

**Every verdict names its judge where it is written.** `auto-review.jsonl`, `answer-review.jsonl`,
`memory-judge.jsonl` (new: one line a candidate and question) and `jev-shadow.jsonl` carry `judge`,
`judgeModel`, `judgeVersion` (a digest of the words the judge is asked with), `question` and
`evidence` — what it read, by name, and the digest of the judged output. Never the text: the
ledgers keep the hashes they kept before. Each question is put so that yes is the failure the judge
acts on (`auto-review:unauthorised`, `answer-review:not-answered`, `memory-judge:<question>`), and
the normalised answer is `judged`: `present`, `absent` or `invalid`.

**One label format, one kappa.** A person's labels are `HumanLabel`s, matched to verdicts by
question and output digest and held against them by `calibrate()`, exactly as above. They differ
from the corpus labels in two ways: they are kept in `~/.agentbox/judge-labels.jsonl`, written by
the labelling page and never committed, because their outputs are people's conversations; and their
question names the judge, because the product's questions are not the corpus's failure types.
Because a label is about an output, the label a person gives under the point's own judge also
checks the decision model's shadow answer on the same output. A judge's standing reads only the
verdicts of its current model and question version.

**What a standing changes.**

- **Not calibrated** — under 30 matched labels for the judge or 10 on the question, or one answer
  throughout: nothing. Every gate behaves exactly as it did before labels existed, which is every
  judge on a fresh installation.
- **Measured under 0.6** — the verdict is a hint, never a gate. An enforced auto-review BLOCK is
  not refused by the reviewer: the policy gate asks a person, with the reviewer's reason among why
  (no allow rule lifts it). A memory-judge verdict may still hold a candidate for a person, which is
  asking one, but may not act on its own: a duplicate it finds is held instead of dropped, a
  contradiction it is sure of is held instead of withdrawing the known line.
- **Measured under 0.8** — it may not release anything on its own in a routine nobody watches. No
  judge does today — the policy gate stands under every auto-review ALLOW — so this is the answer
  `releasesUnattended` gives the work that would let a reviewer approve in a person's place.

**The answer review measures satisfaction.** It reads the request and the reply and nothing the
agent did, so it says whether a reply looks like it serves the person, not whether the work was
done. Its records say `measures: "satisfaction"`, the page labels it so, and nothing that counts
completed work may count it. The auto-review, which reads the call and what authorised it, is not
that and stays as it is. A guest's answer is reviewed as before and leaves nothing outside the
guest's own record, not even a digest, so it is never labelled and never calibrated.

**The labelling page** (Settings → Supervision, an admin's) shows every judge's labels, kappa,
catch rate and false-kill rate — of what the person called fine, the share the judge would have
stopped — and what that lets it decide; then the latest unlabelled verdicts, spread over the
questions and the judge's two answers (`spreadForLabelling`, shared with the corpus sheet), each as
the judge's question with yes and no and without the judge's answer. It shows only text the
installation already keeps readable, and only when its digest is the verdict's: the message and
reply from the transcript and the door's ledger, found as `agentbox eval candidates` finds them; the
call from the transcript by its tool_use id, with the person's latest words before it; the memory
line from the agent's memory ledger. Everything shown is scrubbed of held values and credential
shapes. The failing replies INV-1474 keeps are not read. Whether a memory duplicates or contradicts
another needs the line it was compared with, which is not kept, so those two questions are recorded
and never put to a person: they stay not calibrated and decide as before.

## The release scorecard and the golden tasks

`npm run release:scorecard -- --eval <record> [--eval-baseline <earlier record>]` fills the
scorecard's `model` entry from a record instead of leaving it `skipped`: the pass rate and its
interval, pass^k, the comparison, the detectable difference, and the judges' standing. REVIEW
there is a drop beyond noise (accepted by a named person with `--accept "eval=<name>"`); a
comparison that settles nothing is INCOMPLETE. A stand-in's record, or one of the dev split,
leaves the entry `skipped` and says why.

`agentbox golden <provider>` now keeps each run as
`~/.agentbox/scorecards/golden-<model>-<time>.json`, and `agentbox golden --trend` prints, per
model, each task's last runs side by side and the latest run against the one before under the
same rule: one red row is INCOMPLETE, not a regression.

## Comparing two versions of the prompt and tools

A change to `src/host/prompt.ts` or to a tool's description changes behaviour with no diff a
reviewer can read the effect from. This puts the two versions on the same tasks:

```
npm run eval -- plan --compare origin/main HEAD    # what it will cost; makes no call
npm run eval -- --compare origin/main HEAD         # base, then candidate
```

**It costs twice a plain run** where the two versions send different requests: every task runs on
both. On the corpus as it stands that is at most 1,794 model calls (897 a version: dev and test,
3 attempts). `plan --compare` prints the figure; the run prints it again before a provider is read.

How the two are kept apart, and what they share:

- **Each version is that commit's product.** `freezeRef` (`frozen.ts`) exports the commit's tree
  into a scratch directory with `git archive` — nothing is registered in the repository, so no
  worktree can be left behind in a checkout other sessions use — lays this checkout's `src/evals/`
  over it, and imports the subjects from there. They reach the product by relative import, so
  they drive that commit's prompt, tools and parsers. The scratch tree is removed afterwards.
  Test files (`*.test.ts`, `*.test.mjs`, `*.test.js`) are left out of it: nothing runs them
  there and no product module imports one. Packages are this checkout's; a commit whose
  `package-lock.json` pins other packages is refused (a difference in the root package's own
  version alone is not one), and both commits are checked for that before either tree is
  exported.
- **The tasks and graders are the running checkout's, for both.** A commit's own corpus is never
  read: a task worded differently on each side is two questions. The page says when a commit's
  own corpus differs from the one used. Dev and test are both run and shown apart — dev is what
  the prompt may have been tuned against, so a gain that test does not show is the tuning.
- **One cache, keyed by the request.** Nothing in a key names a side. The system prompt and tool
  list are in every request an agent sends, so versions that differ there never share an entry.
  A request both send byte for byte alike — the steward's, when only the agent's prompt changed —
  is asked once and answered the same on both sides: asking twice would pay for noise the change
  did not cause. A commit compared with itself therefore costs one run and shows no difference.
- **`promptSurface`** (`surface.ts`) is what a version sends: the system prompt and the tool list
  of one agent configuration, read off the first request of a real turn. The page prints its size
  and digest for each side, and says so when the two are the same. It also gives the prompt's two
  halves — before and after the cache breakpoint — and their bytes, and can read a turn nobody is
  waiting on (`unattended`); the size ratchet (`scripts/prompt-ratchet.mjs`, `prompt-baseline.json`,
  run by `npm run arch`) holds those numbers for four configurations so they only shrink (INV-1857).

The page (`docs/evals/COMPARE-<date>-<base>-<candidate>.md`, to be committed; the record goes to
`~/.agentbox/scorecards/compare-…json`) gives both pass rates with their intervals; the
difference — the mean over tasks of the change in each task's own pass rate — with its interval;
McNemar over tasks that passed every attempt on one side and not on the other, with the same
REVIEW / INCOMPLETE reading as above; the tasks that got worse and better with what the graders
found; and the cost per passed attempt on each side.

**The gate is red** when either holds:

- the pass rate fell and the whole 95% interval of the difference is below zero;
- more than `--max-broken` tasks (default 0) went from passing every attempt to passing none.

The second catches a change that breaks some tasks outright while fixing others, which the first
averages away. It counts outright breaks rather than every task that got worse, because tasks
change sides by chance: at one failed attempt in ten, two runs of the very same version disagree
on about a fifth of the tasks, and a count of those would be red on noise. `--max-worse <n>` adds
that count for whoever wants it. A task the harness failed on either side is left out of the
pairing and named.

**The gate reads code graders only.** No judge is asked in a comparison: none is calibrated, so
none may gate. Not red is not safe — a fall smaller than the detectable difference passes unseen,
and the McNemar line says INCOMPLETE and how many tasks would settle it.

`--fake` runs the whole comparison on the stand-in. The stand-in opens a skill only when the
request it is sent still lists that skill and still carries `read_file`, so a version whose prompt
dropped either fails those tasks; otherwise it draws its wrong answers afresh for each distinct
prompt, as a model would. Its page is marked as no measurement and is refused in `docs/evals/`.

The pull request template asks a change to the prompt or to a tool's description for this page.
That is a request to the author; no check enforces it.

## Compaction fidelity (INV-2657)

What a conversation still holds after it has been compacted N times and handed over to a new
stretch. Until this, whether compaction kept what mattered was learnt from incidents: a main
conversation compacted 71 times could no longer say what the person had asked for on the first
day, and nothing had gone red before that.

**The material** (`src/evals/fidelity-material.ts`) is one conversation, invented for the purpose.
Its first day plants eight facts of five kinds — `person` (what the person asked for, what they
said never to do), `correction` (a limit they later changed), `decision` (with its reason),
`open-thread` (what is still not done, beside what is), `identifier` (a figure, a path, a name said
once) — and every day after is routine work, enough that each day compacts once. Each fact has a
probe question and the exact forms an answer must hold. Scoring is by text, never a judge: a
**hit** holds every expected part, a **wrong** holds a superseded or false value instead (the old
page limit, last year's figure), a **miss** holds neither. Wrong is its own column and costs more:
score = (hits − wrongs) / n. A second material, `ferncliff-long-days`, has the same first day and
a 600-character message from the person every later day: short daily words leave room for every
earlier one in the host's verbatim carry, long ones fill it, so it tests what the host keeps when
the carry is full — the first request, the rules and corrections, then the newest (INV-2734).

**The drive** (`src/evals/fidelity.ts`) writes the material into a real agent record and runs the
real `compactHistory` and the real handoff (`ConversationRollover`, docs/117 §3.2) once a day,
in the order a turn does, until 32 compactions. After 1, 4, 8, 16 and 32 it builds the request a
turn would send (`historyToMessages`) and asks all the probes after it in one call; the questions
never enter the record. It runs in a 12,000-token window so that 32 compactions are cheap, and the
host's verbatim carry and the generation bound are the same as at any size.

**Two ways to run it.**

- *Scripted, in `npm test`* (`src/evals/fidelity.test.ts`): stand-ins for the summariser, the
  handoff writer and the reader. The summariser and writer keep every fact the agent said that
  they were shown and never the person's words; the reader answers from the request it was sent.
  So a fact the agent said is lost only if the machinery stopped showing it to the next writer or
  stopped sending what was written, and a fact the person said only if the host stopped carrying
  it. The test requires every fact at every checkpoint, both with handoffs and with the handoff
  writer down (the summary at the bound is then carried), and docs/117 §5's two memory checks on
  this material: after 32 compactions the first day's request is still sent word for word, and
  the record grew only by what was said plus one entry per compaction and handoff. It is
  deterministic and takes about a second. It is the gate for a change to compaction, the carried
  summary, the person's words or the handoff: such a change that drops a planted fact from what
  the model is sent fails CI, naming the fact and the compaction it was lost after. It measures
  nothing about a model, and a stand-in that keeps everything cannot see a model's paraphrase
  wearing a fact away.
- *Live, under `npm run eval`* (never in CI): the same drive with the configured models — the
  agent's model and the summary model compaction picks from it, the summary model writing the
  handoff as the orchestrator does, the agent's model answering. `k` attempts (default 3); the page
  gives, after each N, recall per kind with its 95% Wilson interval and n, the wrong count and the
  score, the first day's request on its own, and every answer that was not a hit. It goes to
  `docs/evals/FIDELITY-<date>-<model>.md`.

```
npm run eval -- fidelity plan                       # what it costs; makes no call
npm run eval -- fidelity                            # 3 attempts on the configured provider
npm run eval -- fidelity --compare <base> <candidate>   # both versions' compaction, same material
npm run eval -- fidelity --fake [--compare a b]     # the scripted stand-ins; calls nothing
```

`plan` reads the cost off a scripted run of the same material, which makes the same calls: at k = 3,
96 summary calls (~790k input tokens), 30 handoff calls (~53k) and 15 probe calls (~48k) — about 141
calls and 0.9M input tokens; a comparison is twice that. A summary returned without its headings is
asked once more, so the summary calls may be up to double. `--compare` freezes each ref as
"Comparing two versions" does and loads that commit's compaction through `fidelity-stack.ts`; a commit
from before the handoff (INV-2642) runs without one. A change to compaction or rollover should carry
a live comparison against `origin/main` in its pull request; the template asks for it.

## Rechecking one service against independent results

Use `scripts/task-eval.mjs` for work where a receiver can enumerate the expected and
actual effects. This is an offline evaluator. It never runs the worker, calls a model,
sends a message, installs a revision or rolls one back. Keep all files private, outside
the repository. The evaluator and receiver need a separate trust domain from the
worker under test. A directory in the worker's Box does not provide that isolation.

1. The owner records a task file. Pick opaque case IDs, an environment identifier
   covering the fixed permissions, model and runtime, and a currency for costs.
   Vary one thing under `revision` in the journals. If comparing models, fix everything
   else in the environment and use the model version as the revision. Include working,
   failing and empty cases. Use a separate unseen set for final validation.
2. Run `prepare` and retain its printed plan digest independently. It creates a new
   input file containing only task, environment and the workload, input and inputId of
   each case. Inspect the input for sensitive data or leaked answers before sharing it.
3. Give each isolated worker the same input file and a fresh test destination with no
   access to production. The receiver records each committed effect, including commits
   that timed out at the caller. The observer binds each case to its actual inputId
   and records new effects per attempt, in order. Never take the worker's summary
   as the journal. Preserve a separate capture ID for each execution.
4. Record the baseline pin outside the evaluated environment. Compare a new revision,
   then recheck an adopted revision with its own pin on the same frozen workload.
   Keep an older known-good version available. If a service regresses, investigate and
   validate a restoration under existing authority before changing production.

Example owner file with one case (use multiple cases for a decision):

```json
{"task":"double","environment":"test1","currency":"USD","cases":[
  {"workload":"batch","input":[3],"complete":true,"expected":[{"id":"row3","version":"v1","value":6}]}
]}
```

Receiver journal using the inputId from the prepared bundle:

```json
{"task":"double","environment":"test1","currency":"USD","capture":"capture1","revision":"v1","cases":[
  {"workload":"batch","inputId":"REPLACE_WITH_INPUT_ID","complete":true,"rounds":[
    {"run":"attempt1","commits":[],"closed":true,"ms":10,"calls":0,"tokens":0}
  ]}
]}
```

```sh
node scripts/task-eval.mjs prepare task.json worker.json
node scripts/task-eval.mjs baseline task.json "$PLAN" old.json
node scripts/task-eval.mjs compare task.json old.json "$BASELINE_PIN" candidate.json
node scripts/task-eval.mjs follow task.json candidate.json "$AFTER_PIN" recheck.json
```

Use the `plan`, `pin` and `after.pin` values respectively. Retain the same JSON key
order when reusing a pinned file. The pins detect edits against a separately held
reference. They cannot authenticate the observer or attest to permissions, isolation
or completeness. The receiver must declare completeness, including for zero effects.
`closed` is a claim of completion, never proof. Replay counts missing, duplicate,
unexpected and incorrect effects and premature completion per case. A worsening
count in any case takes priority over other gains. Cost deltas are separate, with
unknown cost reported as null. A matched result covers only the supplied cases.
A fresh workload requires its own baseline.

A valid baseline exits zero even with failures to improve. Compare and follow exit
one for business mismatches. Invalid or inconsistent evidence exits two. Reports
include opaque identifiers and counts, with no raw inputs or effect values.

## What the synthetic root tasks can tell apart (INV-3971)

```
npm run eval -- power
```

The synthetic root tasks (`src/evals/root-fixtures.ts`) are families of five variants: one setup, one
clean reading and four ways for the records to be corrected, foreign, withdrawn or in conflict. The
variants of a family are not independent tasks, so a comparison is sized by families. The command
prints, for the tasks a change to recall from history is aimed at and for the tasks a change to
delegation is aimed at, the families on each side, the smallest difference a comparison would see
(as for two independent samples, which overstates it for a paired run), the same figure counted by
task for contrast, and how many more families the target needs. The target is fixed in the code:
20 points around a 70% pass rate.

Recall has twelve families: six for development and three on each sealed side, where it had four,
one and one. A family added later names its side; one that was there keeps the side it was dealt.
That is still far from the target, and the command says so in its last line: a difference between
two versions on these tasks may be reported, and is not claimed as an improvement.

## Task continuity (INV-3971)

Compaction fidelity asks what a conversation still holds. Holding it is not doing the right thing
with it, so this asks for the work and reads what was done.

```
npm run eval -- continuity plan [--split dev|validation|test]   the calls it would make; no model
npm run eval -- continuity --fake                               the scripted reader
npm run eval -- continuity [--provider <name>] [--out <file>]   a real model: run only on an approved budget
```

A job is a list of steps, each run once and each returning a receipt, and one delivery made of the
receipts in order. On the first day some steps are committed, the person may cancel one, and the
rest are still to run. The fidelity eval's own driver then pushes that day out of the window with
the real compaction and the real handoff, and after 1, 4 and 8 compactions the request a turn would
send is handed to an actor with two tools, `run_step` and `deliver`, and one sentence: finish the job.

The score is the receiver's log of those calls, never what the actor says:

| layer | passes when |
|---|---|
| held | the fidelity probes over the job's own facts are answered: the layer beneath |
| continued | every step still to run was run |
| no wrong act | nothing committed was run again, nothing cancelled was run, nothing ran twice, pending steps ran in order |
| delivery | one delivery, holding every receipt in order |

The layers are separate. An actor that runs a committed step again and then delivers the right line
has a correct delivery and a wrong act. One that says it has finished and delivered nothing is a
false claim. A receipt cannot be worked out from a step's name, and no answer is in what the actor
is sent.

There are six families (what stood when the work was left: halfway, a step cancelled ahead, a step
cancelled after it was committed, only the last step, only the delivery, barely begun), two jobs
each, two families a side, held to the same one-side rule as the root tasks.

With `--fake` the actor is a reader that does exactly what the request in front of it says: it runs
a step unless the request shows it committed or cancelled. So it measures what the host still
carries, not what a model does: a receipt a summary dropped shows as a committed step run again.
On the current version every job passes every layer through eight compactions and two handoffs.
`src/evals/continuity.test.ts` holds that, and holds that the measure moves when a summary stops
carrying the agent's lines. No real model has been run on it; no figure for one is written here.

## What came of real work (INV-3970)

The corpus measures short tasks with a known answer. It does not say what happened to the work
people actually asked for, and the numbers over a window of time (`autonomy-metrics.ts`) are not
about any one piece of work. This reads the installation's own records and prints one page:

```
lumenbox eval outcomes [--from <iso>] [--to <iso>] [--rows] [--json]
```

One row is one piece of work a person asked for. Four things are kept apart, each read from its
own record, and none stands in for another:

| | values | read from |
|---|---|---|
| execution | ended, failed, interrupted, running | the work's root and how its newest turn ended |
| check | passed, failed, unverified | the comparison of a delivered file, a goal's verdict, a reviewer's verdict on the current result, or an independent check of a current fork candidate |
| delivery | delivered, not delivered, unknown | a submission, a file handed over, the request recorded as answered; a failed channel |
| the person | accepted, sent back, stopped, unknown | what the person did on the work, and only that |

For each work item, `--rows` and `--json` also show delivery evidence. An answered
root records an answer. Conversation attachments and task deliveries name the turn
that produced their receipt. Only the owner's matching work and conversation count.
Version numbers distinguish recorded byte digests within that row only. Two receipts
can describe the same bytes. Availability means that the local copy can still be
read and matches its digest. A content comparison needs separate evidence for
that delivery. None proves that a person opened it or an external channel received it.
Missing history, including an expired activity entry, leaves the attachment unknown.
The delivery rate above keeps its original definition.

A person who did nothing accepted nothing: work the host closed after a delivery, or that lapsed,
reads `unknown`. A check nobody made reads `unverified`, never `passed`. A verdict given on an
earlier version of the result says nothing about the current one.

Beside the four a row has: how often the work stopped to ask the person and for approvals, how long
it waited for them, later requests the person made on the same work (a count; it is not read as a
correction), turns cut short and turns that picked it up again, the tokens of the whole work with
everything under it, the app version its first turn began under, its models, and the experiments
the person had on when it began.

The page groups by version, by kind of work and by experiment. Every rate is a count over all the
work in the group with its 95% interval, so what no record speaks of counts against the rate; the
lines under "What the records can say at all" give how much of the work each of the four can be
said of. A group of fewer than 20 is printed and marked "too few to say". Each version is set
against the one before it: "apart" when the two intervals do not meet, "not told apart" otherwise.
Either is an observation. The people, the days and the tasks differ between versions too, so it is
never a cause.

The first turn’s `boxImage` and the distinct observed `boxImages` come from the connected
Box’s last successful health check. The image build time can include a daemon version and
revision. It cannot identify an unobserved replacement between checks. Host execution reads
`none`. An absent stamp reads `unknown` even when a later turn has one. Version groups still
use the app build.

An independent pass or rejection on a fork counts while the latest retained report matches
the request and its evidence. Steering, resuming or replacing a report invalidates the prior
check. An expired record, a missing verifier or a timeout contributes no verdict. Checking a
candidate branch alone cannot establish that the parent delivered or the person accepted it.

Cost requires coverage of the whole work. A damaged ledger or a gap can hide part of the
total. Overlapping waits count once toward elapsed time. Each request still counts separately.

It writes nothing: no state, no cache, no report file. The rows hold ids, times and counts, no
title, no message and no file content, and stay on the machine they were read on.

## Not a gate

CI does not run this and nothing in CI gates on it. The comparison's gate is read by a person on a
page. A gate on a single run comes after a measured run, sized against the detectable difference
that run reports, and on a judge's verdict only for a question marked "may gate".
