<!-- doc: approvals
     title: Approvals
     family: manual
     status: current
     covers: approval
     audience: user
     updated: 2026-12-21
-->
# Approvals

What an agent may do on its own, what it has to ask you first, and how you answer.

## What it is

An **approval** is your answer to one request: an agent wants to do something that reaches
past its sandbox, such as posting to an outside service, and it waits until a person answers. A
**tool permission** is set beforehand, per agent and per tool: *allowed*, *ask me*, or *off*.
A **credential check** runs before work starts: if the work needs a secret or a connector that
is not there, nothing starts and a card says what is missing.

"Always" is not a blanket yes: it allows that one exact action, for that agent only, until you
revoke it; anything else still asks. Check Settings → Mine → Standing approvals.

A command on [this computer](this-computer.md) offers "always" in two kinds, chosen on its card:
*this command* (its exact text), or *commands starting with* its program and subcommand (such as
`npm test`), never one with `;`, `&&`, `|`, `$(…)` or a redirection. Both hold for that agent, in
that folder, on that Mac. A folder can also be set to *run commands without asking*; the command
still runs under the Mac's isolation and still shows in the conversation. A copy into a read-only
folder and an overwrite are only ever allowed once.

A write to a **file that is run later** always asks, whatever the agent's tool permissions: a
git hook, a CI workflow, a script in `package.json`, a Makefile, a shell startup file, a
scheduled job. Such a file is run afterwards by something else, with someone else's rights, so
the card says "This file will be run later" and who runs it. A change to `package.json` asks
only when its scripts change. Your organisation can allow these writes for one project with a
rule ([Rules reference](reference-rules.md)).

**Full access** is the opposite of *ask me*, for a whole agent: nothing it does waits for anyone.
In its conversations, its routines and its background work, every step that would have asked runs
at once and is recorded as allowed on full access, with what would have asked. That includes your
organisation's *ask* rules, a command on [this computer](this-computer.md) (in a folder connected
for that agent), and a send after the agent read a secret. The agent is told not to ask for
permission and to work things out itself; it comes to you only for a password, key or login it
cannot get any other way.

## How to do it

### In the app

- **Answer a request:** the card in the chat says "Consent needed — <agent> is waiting", what
  the action is in one sentence ("Create the agent OpsOne"), and what the agent says about it in
  its own words. *Exact action* opens the exact text you are allowing, which is what *Always*
  covers. Press *Allow once*, *This session*, *Always* or *Refuse*.
- **Set what an agent may use:** Configure → Tools. Click a tool to cycle allowed → ask me →
  off; an *off* tool is not offered to the agent at all. The row above sets a whole group —
  Desk, Web, Code, Team, Other — to *allow*, *ask me* or *off*. A dashed chip is one your
  organisation already asks about; hover it to see where that comes from.
- **Give an agent full access:** on the agent's page → Tools, tick *Full access*. Only the
  agent's owner or an administrator can tick or untick it; for anyone else it is greyed out.
  Turning it on or off is a new configuration version, so History shows who did it and when.
- **Revoke an "always":** Settings → Mine → Standing approvals → *Revoke*. The next identical
  action asks again.
- **Fill in what is missing:** a "Before <agent> can start <task>" card lists each missing
  secret or connector, with a button to Settings → Team (secrets) or Settings → Channels
  (connectors). The work starts by itself once they are in place.

### In a chat

- Use the ID on the card, for example `/consent a123 allow`. Replace `allow` with
  `deny`, `session` or `always` to choose another decision. An acknowledgement alone
  cannot give consent or accept work. To accept a task in review use `/accept t63`
  with the actual task ID in the original chat.
- Approvals that require extra verification must be allowed in the app. You can
  still refuse them in chat.
- In Feishu the card has three buttons: 允许这一次, 一直允许, 拒绝.
- Your answer counts as yours, the same as a click in the app: the agent is told and carries
  on by itself. If your chat account is linked to you as a member here, the record names you
  and the chat you answered from, and you answer as you could in the app (a member of the
  agent's sandbox who may direct agents, or an Admin).
- 一直允许 needs a linked member. A chat account that may direct agents but is not linked to a
  member can answer once or for this session, and the record names the account; if it sends
  一直允许, nothing is decided and the reply says to answer once or this session, or to grant it
  in the app. The phone app cannot grant 一直允许 at all.
- An account that may not direct agents here answers nothing, and the reply says why.
- When a request ends, the card in the chat says so. Answered in the app or in a chat, expired
  because nobody answered in time, or withdrawn because the work was stopped or cancelled or
  the agent was removed: in Feishu the card turns grey, loses its buttons and shows how it
  ended (已允许, 已拒绝, 已过期, 已撤回), and for an answer who gave it and where. An expiry is
  never shown as a refusal. Where the card cannot be rewritten, the chat gets one short line
  with the same words instead; [Channels](channels.md) lists what each chat app can do.
- If a card could not be updated and you press it after its request ended, the reply says the
  request is no longer waiting. Nothing is decided by that press.
- When something is missing before work can start, the agent replies "<agent> 开始前需要：" and
  one line per item. Once they are set, the task starts by itself; you do not send it again.

### From the command line

- Standing rules for the whole installation are Markdown files in `~/.agentbox/rules`, one per
  rule, each saying what it matches and `allow`, `ask` or `deny`. The
  [rules grammar](reference-rules.md) lists every field.
- `AGENTBOX_TIER_GATE=enforce` makes LumenBox ask before every action that reaches past the sandbox.
  By default it only records them.

## Where to see the result

- Once a request is answered, the conversation keeps one line where it was answered: "Allowed:
  <the action, in one sentence> · this once · you · 10:42", or "Refused: …" with your reason. It says who answered
  and where (in Feishu, on a phone), and also when nobody answered in time. Click the line to see
  the exact text you allowed. It is still there after a reload, and everyone who can read the
  conversation sees it. The phone app does not show it yet.
- Each tool step in the chat carries a mark: `allowed`, `asked you`, `waiting for you` or
  `refused`. Click it to see which rule or setting decided.
- Settings → Mine: your standing approvals, and *Would have asked (last 7 days)* — what
  LumenBox would ask about if the gate were enforced.
- The Tasks tab: a task held for a credential shows "<task> is waiting: before it can start".
- On a phone: a request waiting on you reaches the phone even in the quiet hours you set, without
  sound or vibration; quiet hours hold back only "work finished" notifications, and those are not
  sent again when they end. The phone's push diagnostics show whether each recent notification was
  sent and, if not, why, and can send a test notification.

## Limits

- A request waits until somebody answers, for at most an hour. One nobody answered expires: the
  record, the agent and the page are told it expired, never that somebody refused it, and a late
  click cannot run it.
- A request ends with what it was for. When the work is cancelled, the agent's turn is stopped
  or the agent is removed, its requests are withdrawn and leave "Needs you" at once.
- *This session* lasts until the app restarts.
- A request a routine's run made is answered for its next run: that run's same step uses your
  answer. Nothing is posted into a conversation, because the run that asked has already ended.
- An agent's *allowed* never lifts an *ask* or a *deny* your organisation set.
- Some tools that only talk to you are allowed or off, never *ask me*.
- Full access never lifts a *deny* your organisation set (an organisation that needs a hard line
  writes *deny*, not *ask*), a task you scoped to L1 or L2, a stop you pressed, or the folders an
  agent may reach on this computer. Connecting a new folder still needs you at the picker.
- A file that is run later is recognised by its path, and in a shell command when the command
  plainly writes it (a redirection, `tee`, `cp`, `mv`). A program that writes such a file itself
  is not seen. A task at L1 or L2 is refused such a write instead of asking.

**Task levels.** L3 aims for an intermediate result that a person finishes. L4 aims to
complete more of the task. For both explicit levels, ordinary foreground and background
shell commands in a sandbox run offline by default. Requests for network access need
applicable authorization. Commands asking for desktop access or credentials also go
through separate checks. An automatic default level does not by itself impose that
offline launch policy. Other restrictions still apply. The level alone cannot guarantee
network isolation for the entire sandbox.

**Browser confirmation.** Managed Docker and Kubernetes sandboxes receive the host verification key at creation. Update existing sandboxes before using browser approvals. On a separately managed sandbox, set `BOXD_BROWSER_APPROVAL_KEY` to the base64 DER public key (SPKI) exported from the host's `browser-consent.pem`. Keep the private key on the host. Update the public key when the host key changes.

The sandbox verifies the host signature for one request, one daemon start and a limited time. Check the destination again if the page changes. Page labels alone cannot establish what a website will do. This check covers the browser tool only.

Programs with root access in the sandbox can operate the browser outside this tool.
If the server also runs inside that sandbox, its signing key is within reach of the
same programs. Keep the server and any browser requiring independent approval in a
separate environment from workloads you do not trust.

## Next

- [Agent](agent.md): where Configure is.
- [Channels](channels.md): answering from Feishu or DingTalk.
- [Automations](automations.md): what happens to a routine that lacks a credential.
