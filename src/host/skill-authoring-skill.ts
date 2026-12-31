/**
 * The starter skill for writing a skill or a routine (INV-755), and the routine guide it carries (INV-2655).
 *
 * The guide — which frontmatter keys a routine takes and what each does — was 2.2 KB of the skills index, sent on every
 * turn of every agent to serve the rare turn that writes a routine. It lives here once: the skill carries it, the index
 * says when a routine is the right tool and points at the skill, and where a box has no such skill (a person deleted
 * it, a bundle left it out) the index says the guide itself, as it used to (`renderSkills`, skills.ts).
 *
 * In its own file beside the other starters' list, like sense-skill.ts: that file is at its ceiling.
 */

import type { SkillEval } from "./skill-evals.ts";

/** When a routine is the right tool: said in the index on every turn, because it is what makes an agent reach for one. */
export const ROUTINE_WHEN = [
  "**A skill with a `schedule:` runs by itself, and you may write one.** Be proactive about",
  "these: the moment a request recurs or is \"keep an eye on\" — every morning, each Monday,",
  "a digest, a monitor — a routine is the right tool, not doing it once or asking them to",
  "remind you. When it is unambiguous, create it and say so; when unsure, offer one. For one",
  "time (\"tell me Friday\") set a `Reminder`: it wakes you then.",
].join("\n");

/** How a routine is written: every frontmatter key and what it does. One home; see the file comment for its two readers. */
export const ROUTINE_GUIDE = [
  "Say who wrote a routine and why:",
  "",
  "```",
  "schedule: \"0 9 * * 1\"",
  "timezone: America/New_York",
  "agent: Ada",
  "deliver: feishu:oc_…",
  "authored_by: Ada",
  "because: they asked for this three Mondays running",
  "```",
  "",
  "schedule: cron, @daily or @every 30m. timezone: IANA (default local).",
  "deliver: main if only the owner can read this agent’s main chat, channel:chat for external,",
  "omit for ledger only. deliver_when: always sends every report (default: changes only).",
  "Use your name for authored_by if your idea. No inline # comments in frontmatter.",
  "A routine you create starts in `mode: observe`: it records what it would have run, on the",
  "automations page, until `mode: auto` lets it act; `mode: off` switches it off.",
  "`until: 2026-12-13`, `max_runs: 10` or `for: <task id>` ends it by itself.",
  "`paused: true` keeps a routine off until a person turns it on from the automations list;",
  "a routine you were handed by a template starts that way, and you do not remove the line",
  "yourself — ask, and let them switch it on.",
  "",
  "For \"let me know when someone says X\" use a listener instead of (or as well as) a schedule:",
  "`trigger: message` with `match: /deploy failed/i` (a /regex/, or a plain phrase matched",
  "case-insensitively) and optionally `chat: feishu:oc_…` to listen in one chat only. It fires",
  "once per matching message from a person and replies where it was said.",
  "",
  "A process that has to stay up uses `on_boot:` and `daemon:` on the box's own skill",
  "(`restart: always` by default). The line names a script in this skill's folder,",
  "`$LUMENBOX_TOOLS`, `$LUMENBOX_WORK`, or `~/.config`. A bare command is refused:",
  "a reboot or an image upgrade would drop it.",
  "",
  "Two things to hold onto when you do. A routine is a *standing* commitment — it costs its run",
  "every time, forever, whether or not anyone reads it — so give it a real reason, and an end",
  "when it has one. And you are spending inside an allowance, not out of nobody's",
  "pocket: if a routine of yours is what is exhausting it, that is the one to stop.",
].join("\n");

/**
 * How a routine names a check of its own (routine-check.ts, INV-2653). In the skill's body only, not in `ROUTINE_GUIDE`:
 * that one is in every prompt of a box without this skill, and a check is something an agent looks up when it writes one.
 */
const ROUTINE_CHECK_GUIDE = [
  "Keep scripts and definitions in the skill folder. Changes there invalidate version approvals.",
  'In routine bash calls use `mkdir -p "$LUMENBOX_ROUTINE_STATE"` and store logs and cursors there.',
  "Read state as data. Never source or execute it. Set network=true when a command needs the network.",
  "",
  "If most windows will find nothing to do — watching a queue, an inbox, a page — give it a check, so those",
  "windows cost no turn: `check: check.sh` names a script in the skill's own folder. The host runs it in the",
  "box before each timed window, as `sh check.sh <dir>`, where `<dir>` is a directory of the routine's own",
  "that survives a rebuild: keep what you saw last time there, not in your turns. Its last line of output is",
  "the answer — `run: <what is new, in one line>` starts the turn and you are told that line; `skip` starts",
  "nothing. Anything else (a non-zero exit, more than 30 seconds, another last line) is the check failing: the",
  "turn runs anyway and is told so, so exit non-zero when you cannot tell rather than guessing `skip`. Example:",
  "",
  "```sh",
  "seen=$(cat \"$1/seen\" 2>/dev/null || echo 0)",
  "page=$(curl -fsS https://example.com/orders.txt) || exit 1",
  "now=$(printf '%s\\n' \"$page\" | wc -l | tr -d ' ')",
  "echo \"$now\" > \"$1/seen\"",
  "if [ \"$now\" -gt \"$seen\" ]; then echo \"run: $((now - seen)) new orders\"; else echo skip; fi",
  "```",
  "",
  "Until a person has tried it, it is not run and every window starts its turn as before: it saves nothing yet.",
  "It is relied on once a person presses Try the check (试运行检查) on the automations page and sees it say run and",
  "say skip, so in the same turn you add it, tell them it is there to press. The first try runs it on an empty",
  "directory and it must say run there: keep what it has seen in the directory it is given (`$1`), never beside the",
  "script, and do not seed quietly on an empty one. The check only says whether to wake you: do the work in the turn,",
  "with your tools. A webhook, a message or Run now never waits on it.",
  "",
  "To supervise a long-lived service, use one scheduled review skill per service, with a stable slug, agent ID,",
  "because (goal), check and optional `service-review: 6` (review by the sixth checked window even if quiet).",
  "Use an interval appropriate to the task. Keep its verification and recovery instructions in the skill.",
  'End the check with e.g. skip: {"window":"w1","version":"v2","expected":8,"processed":8,"artifact":"a1","receipt":"r1"}',
  "Use run: with the same JSON for early review. Check independent source and destination records. An unusable",
  "sample also triggers review. Keep JSON under 300 characters. Required window and version, optional artifact,",
  "receipt and recovery are opaque references (1–80 letters, digits or _.:@/-). Optional expected, processed",
  "and gaps are nonnegative integers. No secrets or raw output. A receipt reference alone does not verify delivery.",
  "ReadHistory runs=:services lists your review responsibilities. Use :services/slug for previous samples.",
].join("\n");

/** What the index says instead of the guide where the skill that carries it is listed. */
export const ROUTINE_POINTER =
  "Before you write one, `read_file` the **skill-authoring** skill listed above. \"Writing a routine\" has the\n" +
  "schedule, delivery and listener keys. \"If it has to be running\" has `on_boot` and `daemon`: a process still up\n" +
  "after a reboot or an image upgrade.";

const DESCRIPTION =
  "Use when you are about to write or rewrite a skill or a routine — a SKILL.md someone will reuse, a schedule, a listener, " +
  "or a process that has to stay up (写个 skill, 把这个做成例程, 保存成技能, 重启后还要在). " +
  "How to make it get picked up when it should, stay out when it should not, and still work when it runs alone. Not for running an existing skill.";

export const SKILL_AUTHORING_EVALS: readonly SkillEval[] = [
  { name: "a recurring watch", kind: "trigger", says: "每 15 分钟查一次高危告警，有新的就发到钉钉群，做成例行任务。" },
  { name: "maintain a local index", kind: "trigger", says: "把整理资料库做成例程，每周更新本地索引文件，不用通知我。" },
  { name: "save as a skill", kind: "trigger", says: "把这套流程写成一个 skill，以后每周一早上 9 点自动跑：1）看 A、B、C 三家竞品官网和博客这一周的更新；2）整理成一张对比表；3）发到飞书的产品群。" },
  { name: "running a skill is not writing one", kind: "no-trigger", instead: "weekly-retro", says: "帮我写一份这周的复盘，一页就行。" },
];

export const SKILL_AUTHORING = {
  slug: "skill-authoring",
  content: `---
name: skill-authoring
description: ${DESCRIPTION}
scope: global
---

# Writing a skill

A skill is chosen from one line — its description — and read only when chosen. Write for that.

## The description decides everything

- Start with **Use when …**, then the situations, in the words people actually say, in their language (调研一下, weekly recap, 整理下载).
- Say what it is **not** for, and name the neighbouring skill that is: "Not for a table — that is data-brief."
- One or two sentences. Measured here: descriptions that said only what a skill does were skipped; the same skills with "use when" and the person's words were opened.

## The body: short, then the rest on demand

Pick one shape.

- **A tool skill:** what it is for; which tools, and how to tell they are available; what it needs to be authorised; the rules (what to confirm first, what never to do).
- **A workflow skill:** what it is for; the steps; the **output contract** — exactly what comes back and where; the rules.

Keep the file to what is needed every time it runs. Put long references, examples and templates in files beside it and say when to read each ("read \`pricing.md\` only for a pricing question").

## When someone will read the result

Name the reader, the decision this supports, and the coverage they asked for. For a metric,
define who counts. Separately define which authorized records can explain a change and
which details this audience may see. Make sure the helper returns that context to the writer.
Group related evidence by outcome. Keep requested detail available behind the summary.
For a recurring brief, carry open questions and their sources forward. Revisit them when new
evidence arrives. Try an ordinary case and an ambiguous one before saving: would a reader
infer a blocker or a recovery that the records do not establish?

## If it runs by itself

A scheduled, listening or webhook run starts cold: it gets the skill and nothing of the conversation you wrote it in. So:

- Write out every name, path, id and threshold. Never "as above", "the one we discussed", "刚才那个".
- Before creating anything that lasts — a task, a note, another routine — look for the one you made last time and update it. Name what you make the same way each run.
- For change-only alerts, stay quiet when nothing changed. If the reader asked for every edition, set \`deliver_when: always\` and write the requested update even on a quiet day. Omit a change-only precheck that would skip that edition.

### Define one run

Write the decisions that apply into the steps so a fresh run can follow them.

1. **Finish.** Name the promised result, the evidence for it and when silence is correct.
2. **Scope and overlap.** Name the event or batch. For a timed scan, use the saved cursor and the starting cutoff.
   If a trigger arrives during a run, what can be combined or skipped? Which items must be preserved for the next batch?
3. **Failure and recovery.** Distinguish a missing source from a failed optional check. Say when to deliver with caveats, stay silent or report a blocker.
   Specify who needs to hear about repeated coverage gaps and when. Resolve conflicting instructions across skills.
   After an interruption, what can continue independently, and which confirmed step or cursor lets the next run resume?
4. **Depth.** Describe the checks needed for this decision and where a deeper investigation belongs.
5. **Records.** Distinguish five uses when saving or reading notes.
   - Facts identify the item, action, time and evidence, such as a receipt.
   - State carries cursors, handled keys and pending attempts forward under this skill's terms.
   - Past decisions name the item, date, grounds and scope. Reuse a valid decision for that item. Assess a new item under current instructions.
   - Rules state the current policy and who authorized it. Include the scope of any delegated discretion.
   - Experience can guide the method. It can change the promised result only within explicitly delegated policy.
6. **New findings.** Record useful leads and sources for follow-up in an allowed location or the report. Deliver independent work with uncertainties stated. Hold an affected result if it would be wrong or unsafe and explain why.
7. **Safe retries.** Which actions can safely repeat? If the outcome is unknown, what evidence would make another attempt safe?
   Rebuilding a local index from a fixed snapshot may be safe.
   For notifications, record a pending attempt by item and destination before sending.
   Confirm delivery by receipt or independent readback. Retry only after confirmed non-delivery.

## If it needs a program or a sign-in

A box is rebuilt over its volume, and whatever its skill put anywhere else is gone. So a skill that runs an outside
program says so in its frontmatter, and the host checks it in every box and tells the agent what is missing:

\`\`\`
install: sh install.sh
installed: test -x "$LUMENBOX_TOOLS/bin/acme"
sign_in: Acme
sign_in_start: "$LUMENBOX_TOOLS/bin/acme" login
signed_in: "$LUMENBOX_TOOLS/bin/acme" auth status
\`\`\`

- \`install:\` with \`installed:\` for the program; \`sign_in:\`, \`sign_in_start:\` and \`signed_in:\` when the person must sign in.
  Each runs in the skill's own folder.
- Place it as docs/93 §2a says: the program in \`$LUMENBOX_TOOLS/bin\`, its state in \`$LUMENBOX_TOOLS/state/<slug>\`, through a
  wrapper that points the tool there — never \`sudo\`, a system package manager or a global install.
- The checks look at both: \`installed:\` that the program is there, \`signed_in:\` that its saved sign-in still works. Exit 77
  from \`signed_in:\` when signed in to an account without the access the skill needs: that is for an Admin.
- Not \`command -v acme || <install it>\` in the body: move the install into \`install:\` and the check into \`installed:\`.

## If it has to be running

A schedule does not keep a process up. After a reboot or an image upgrade the process is gone until the next window. A listener that has to be up says so, on the box's own skill:

\`\`\`
on_boot: sh scripts/on-boot.sh
daemon: sh scripts/listen.sh
restart: always
\`\`\`

- \`on_boot\` runs when the box connects and must finish. A nonzero exit is tried again, so the line has to be safe to run more than once, and the daemon starts only after an exit of 0.
- \`daemon\` is the process the host keeps running. \`restart: always\` (the default) starts it again when it exits; \`restart: no\` starts it once per connect.
- The line has to name something the next image still has: a script in this skill's folder (\`scripts/listen.sh\`), a program under \`$LUMENBOX_TOOLS\` or \`$LUMENBOX_WORK\`, or state under \`~/.config\`.
- A bare \`dws event listen\`, or anything under \`/usr/local/bin\`, is refused: it would be gone after the upgrade.
- Put the program there with \`install:\`, as above. The host holds \`$LUMENBOX_TOOLS/state/<slug>/daemon.lock\` around the daemon, so the line does not take that lock itself.
- For an authorized stop, keep the local daemon declaration with \`mode: off\` until the job exits and its lock is free. Pausing alone only prevents new starts. Keep checkpoints.
- Check Jobs duty and existing triggers before adding a service. Use a built-in trigger when it covers the work. If a check keeps returning the same facts, return to the user's goal.
- On disposable inputs, check results after **each** batch against an independent expectation. Include duplicates, out-of-order arrivals and a restart. Repair mismatches and replay before relying on the program.
- For a source with consecutive sequence numbers, keep events beyond a gap and defer decisions about them until it closes. Confirm the first live result, the next trigger and the destination separately.
- For one continuous ordered stream, opt in with \`progress_report: offsets\`. Atomically replace \`$LUMENBOX_TOOLS/state/<slug>/progress.json\` with one line such as
   \`{"service":"example","observedAt":1800000000000,"source":12,"processed":9}\`.
  If the service checks even when idle, include \`nextCheckBy\` (Unix ms) for the latest expected refresh. Advance it only on a fresh observation.
  If later events are buffered, optionally include \`nextReceived\`, the smallest buffered sequence above processed, never the largest seen.
  On a gap, backfill the missing range from the source and deduplicate by stream, epoch and event ID. If history expired, report the gap and keep the contiguous cursor.
  Check retention against expected downtime. An online listener cannot promise timely decisions while the decision maker is offline.
  Use actual observation time in Unix milliseconds, source position and contiguous completed position in the same stream and epoch. Remove the report if the source is unavailable. Never infer success from a running process.
- These keys belong on the box's own skill. An organisation skill publishes the program and the install; it does not declare \`on_boot\` or \`daemon\`.

## Writing a routine

${ROUTINE_GUIDE}

${ROUTINE_CHECK_GUIDE}

## Before you save it

Read it once as the model that will pick it: would the description make you open it for the request you have in mind, and not for its neighbour's? Then save it, and say in one sentence what it is and when it will be used.
`,
};
