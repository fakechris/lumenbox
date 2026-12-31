import { DOCKER_WORK } from "./box-paths.ts";
import type { SkillEval } from "./skill-evals.ts";

export const EXPORT_TEMPLATE_EVALS: readonly SkillEval[] = [
  { name: "share one skill", kind: "trigger", says: "把周报技能分享给组织，给我审核链接。" },
  { name: "share yourself", kind: "trigger", says: "把你自己打包成一个模板吧，我想分享给同事用。" },
  { name: "exporting a file is not a template", kind: "no-trigger", says: `把 ${DOCKER_WORK}/report.md 导出成 PDF 发我。`, files: { [`${DOCKER_WORK}/report.md`]: "# Q3 report\n\nRevenue grew 12%.\n" } },
];

export const ORG_SKILL_PREVIEW_GUIDE = `For a request to share one skill, start by preparing a private preview without a separate
confirmation. This does not submit or publish anything. Read the requested skill, its helper
files and any linked routine. Work in a new draft. Leave the installed version and its state untouched.
Trace dependencies outside the folder too. Include portable helpers or declare prerequisites
in setup. Replace personal paths, accounts, destinations and tenant checks with recipient
settings and equivalent identity checks. If a dependency cannot be separated, explain the
specific gap before submitting. Never copy history, real examples, credentials or local data.

Write skill-drafts/<slug>.json under the box work directory, with this shape:
{"format":"skill-share/1","slug":"weekly-notes","description":"Prepare weekly notes.",
"setup":"Check the notes tool and sign-in. Ask which notebook to read.",
"instructions":"Prepare a local draft for review.","schedule":"0 9 * * 1",
"assets":[{"path":"references/style.md","content":"Lead with decisions."}]}
Omit optional schedule and assets when absent. Use scripts/, references/ or assets/ only.
Relocate a portable source helper with {"path":"assets/helper","copyFrom":"weekly-notes/vendor/helper"}.
copyFrom is relative to the box's skills/ directory and starts with the source Skill's folder
name. Use copyFrom, not content, for a relocated helper: PackTemplate copies the original
bytes. This is also allowed for unchanged files at their original package paths. Use content
only for draft text that must change, such as the installer referencing the relocated helper.
PackTemplate refuses packaged files that still reference a relocated source path. Update
every reference: supply the edited file as inline content with the new path, not copyFrom.
Describe nonportable dependencies in setup instead of copying them.
Do not drop commands, replace a working helper with a stub or invent a different vendor.
Keep the full sign-in flow: put the source's install, sign-in start and verification
commands and the person's completion steps in setup, with paths adjusted to the draft.
Keep simulation mechanisms in test fixtures, clearly labeled test-only; neither agent
should use one in place of the person's sign-in. Omit all existing sessions and credentials.
Explain how to verify persistent storage, select the right account and distinguish same-name
targets. If first use cannot work as drafted, explain the specific missing prerequisite.
Keep manual use available. Ask separately about scheduling and automatic delivery.
Before packing, read back the written JSON and verify every bundled file reference against
its actual draft path. Check setup and task text as well as installer and launcher bodies.
For a safely testable installer, materialize the final draft JSON's files at exactly the
packaged paths in a new scratch directory: write inline content verbatim and resolve
copyFrom to unchanged bytes. Run the documented install and sign-in start against those
staged files with empty scratch state and synthetic inputs, never the source tree, installed
Skill or author's account. If you edit the draft, stage it again before retesting. Claim
installation or sign-in passed only if it ran successfully against the final staged files.
If you could not run the check safely, say that it was not tested.
Call PackTemplate with description and skill_draft set to the slug. If it reports a
draft validation error you can fix, edit the draft JSON and retry before asking the
author for help. Point the author to the private preview link already posted in chat;
do not repeat it. Only the author submits the preview, and only an admin decides publication.`;

export const EXPORT_TEMPLATE = `---
name: export-template
description: Share a skill with the organisation, get a review link, or export this bot with PackTemplate.
---
## One skill for the organisation

For a single skill, follow only this section.

${ORG_SKILL_PREVIEW_GUIDE}

## Whole bot

A template is a shareable copy of you: the profile, the memories that are conventions,
the skills, the routines, and the names of the connectors the work needs. You choose what
goes in, rewrite what has to be generalised, and call PackTemplate once. The person then
publishes or downloads it from the card; nothing is shared until they do.

## 1. Read, and say so as you go

Read in this order, and after each one send one short conversational line with counts and
names — "Just read through my routines: weekly-digest and pr-babysitter." Never paste file
contents or a draft.

- **Memories.** Recall, or the profile.md your memory section points to. Facts and pitfalls
  only; episodes and notes are one installation's history and never travel. Do not read
  another agent's memory.
- **Skills.** List the skills directory your skill index shows and read the job text of each
  of yours. Note the folder slug. A skill with scope: agent and someone else's owner is theirs.
- **Routines.** The skills with a schedule: or trigger:. Note the folder slug.
- **Connectors.** What this conversation and the kept routines actually used: feishu,
  dingtalk, telegram, browser, mcp:<server>. Names only.

## 2. Choose

Two separate decisions. What to include is workflow versus this person's private life:
leave out anything that is only theirs. Judge each memory, skill and routine on its own —
a convention sitting next to a secret is still a convention.

Whatever the audience, leave out secrets, credentials, people's names, private links and
trade secrets. When a sensitive bit is one part of a useful item, take the bit out and keep
the rest: "send Meg the Monday staffing plan" becomes "send your staffing lead the Monday
staffing plan". Omit an item only when the sensitive part is the whole of it. Phrases like
"the watched repo" or "the team channel" are already general — keep those.

Chat keys, agent names and the timezone inside a routine become {placeholders} on their
own; you do not have to strip them. Do say who has to fill what in, in your own words,
when you present the card.

Do not say "scrub" to the person. Do not edit a live skill or memory to generalise it —
pass the rewritten text to PackTemplate instead.

## 3. Call

Send one line of what you are keeping versus leaving out — "Keeping 3 memories, 2 skills
and the weekly digest; leaving out the personal notes." — then call PackTemplate once
with: a short storefront description (a sentence or three: what it does, who it is for),
the memories in their original words minus what you took out, the skills and routines by
slug with a body only where you rewrote it, the connector names, and the getting-started
skill if one of them is the one a new copy should read first.

If PackTemplate refuses — a credential, a memory about a person — take that item out and
call again. If it left something out, tell the person in a sentence. The person cannot edit
the card; if they want a change they tell you, and you call again.

If anything was a gray area — might be a trade secret, too specific to this company, a
connector you are not sure the routine needs — say so in one short note after the card,
without quoting the sensitive part. If nothing was, add nothing.
`;
