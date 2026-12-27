<!-- doc: skills
     title: Skills
     family: manual
     status: current
     covers: skill
     audience: user
     updated: 2026-12-26
-->
# Skills

What an agent knows how to do, written down so it does it the same way next time.

## What it is

A **skill** is a `SKILL.md` file in a sandbox, under `/home/box/work/skills/<name>/`: a description
of when it applies, and the steps. An agent reads a skill when a request matches its
description. Agents write skills themselves when they work something out; every sandbox also starts
with a set of starter skills. A skill with a `schedule:` or a `trigger:` is a routine (see
[automations](automations.md)).

In an organisation, an Admin can publish a skill to everybody: an **organisation skill** is
available in every sandbox, the same everywhere, and read-only there.

New sandboxes start with seven skills, including operations duty. In **Settings → Skills & extensions → Extensions** an administrator can add optional skills to this sandbox or search ClawHub. Submitting a search sends your query to ClawHub. Selecting a result downloads its files for review. Choose a target agent and review the source, instructions and every helper file before publishing. Local imports with `lumenbox skills import` use the same review. The agent selection controls the prompt index. Other agents and coding engines with access to this sandbox can still read its files.

To connect a remote MCP service, choose **Add custom MCP** in Extensions. Test the connection and select the tools to allow. The wizard defaults to this sandbox. Clearing all tools in the connection’s permissions pauses it. Only an administrator can grant installation-wide access or confirm running a local command.

LumenBox also ships a skill for *other* coding agents: `lumenbox skill install` gives Claude
Code or Codex a skill that drives LumenBox through its MCP endpoint.

## How to do it

### In the app

- **See the skills:** type `/` at the start of the chat input. A menu lists the skills in this
  agent's sandbox; picking one writes "Use the … skill." in the chat input for you to send.
- **Review imported skills:** open *Skill drafts* under *Skills & extensions*.
- **Publish a skill to the whole organisation** (Admins): Settings → Team → *Organisation
  skills* → *Publish or update a skill*. Choose a skill folder on your computer, a skill of a
  template file, or a skill in a sandbox you may enter, and press *Publish*. Publishing a name that
  is already there makes a new version. *Withdraw* removes it from every sandbox. Tick *Required*
  to have it read even in a sandbox that has its own skill of the same name.
- **Offer a skill of yours to the organisation:** Settings → Mine → *Offer a skill of mine to
  the organisation*: choose a sandbox and one of its skills, press *Offer it*. An Admin sees it under
  Settings → Team → *Organisation skills*, with every file it holds, and approves it (it is then
  published to everybody) or declines it with a reason you read on the same page.

### In a chat

To share a recipe, ask “Prepare my weekly notes skill for organisation review. Show me the files first.” Open the preview and check every example and script for personal names, accounts, destinations and paths. Ask the agent to revise the draft if needed. Preview again before offering it. Choosing a skill directly from a sandbox offers the original files.

After submission, send the *Admin review link* to an organisation admin. It identifies this submission without granting access. Admins can also inspect the offer in *Settings → Team → Organisation skills*. For a second opinion, connect your personal sandbox, pick an agent and press *Prepare review draft*. This uploads the files as an attachment to that sandbox. Review the draft before sending it. The admin decides whether to approve.

After approval, admins can copy the *Organisation skill link* from the library. Authors can also copy it from *Settings → Mine*. Members can open the link, choose an existing agent and press *Set up in chat*. Check and send the draft to choose an account, sign in and try the skill. Suggested schedules stay off. Request scheduling and automatic delivery separately, specifying the timezone and destination. If the content changes or is withdrawn, ask the author for the current version.

There is no skill command in a chat. Ask for the work; the agent uses the skill whose
description matches. To make a new skill, ask the agent to write one down once it has done the
work. The agent reads the starter skill `skill-authoring` first (Files → `skills/skill-authoring`).
A process that has to stay up after a reboot or an image upgrade is written there, as `on_boot:`
and `daemon:`.

### From the command line

```
lumenbox skills import <dir> [--agent <name>]           # each skill becomes a teaching draft
lumenbox skills improve <skill-dir> --material <dir>    # propose a better version from examples
lumenbox skill install [--claude] [--codex]             # the LumenBox skill for Claude Code / Codex
```

`skill install` copies the skill into `~/.claude/skills/lumenbox/` (Claude Code, the default)
or `~/.codex/skills/lumenbox/` (Codex), and prints the MCP line to add. It never edits that
client's configuration. The line needs a token: Settings → Mine → *Your MCP tokens* → *Issue*.
The app must be running.

## Where to see the result

- The `/` menu in the chat input.
- The agent's *Files* tab, under `skills/`.
- Settings → Team → *Organisation skills*: each skill's version, who published it and when, how
  many sandboxes are up to date, and by name every sandbox that is behind, not connected, or where the
  skill was changed from inside (it is written over).
- The [skills that ship](reference-skills.md) reference: every starter skill, generated from
  the code.

## Limits

- A skill lives in one sandbox. Agents in another sandbox do not see it, unless an Admin published it
  as an organisation skill.
- An organisation skill cannot carry a password or a key, a schedule or a trigger; publishing
  one is refused and says why. A sandbox that is not connected gets it when it comes back.
- A skill can say what it installs and which sign-in it needs. When the organisation requires
  such a skill, your agent sets it up in your first conversation and gives you the link or code
  to sign in yourself; it never asks for your password, and it mentions this once.
- A skill whose file cannot be read, or has something wrong in it, is not loaded. The Skills page names it, says
  which of the two it is and what to do; it comes back by itself once the file can be read.
- A starter skill is updated by a release only if nobody changed it.
- An MCP token is shown once. Copy it when you issue it; revoking it stops it at once.

## Next

- [Automations](automations.md): a skill that runs by itself.
- [Templates](templates.md): skills travel with a saved agent.
- [Memory](memory.md): facts, as opposed to how-to.
