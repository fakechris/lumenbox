<!-- doc: agent
     title: Agent
     family: manual
     status: current
     covers: agent
     audience: user
     updated: 2026-12-25
-->
# Agent

The one you talk to: how to make an agent, configure it, and see which version is running.

## What it is

An **agent** is a named AI that works in one sandbox, with its own desktop, memory, skills and
tools. Several agents make your team: they message each other and hand work to each other. A
**team** is a label that lists agents together; an agent can be on up to 5 teams.

A saved configuration is not the running one: a change applies from the agent's next turn, and
a turn already running keeps the version it started with. Check the `config vN` chip beside
Configure.

## How to do it

### In the app

- **Make an agent:** press `+` on the first sandbox heading in the sidebar. Write one, or pick one *From
  catalog*. It is made in your sandbox, whichever agent is open; the panel says where, and lists any
  other running sandbox you may choose instead. To make one from a saved agent, use the sidebar *Templates* button.
- **Configure it:** pick the agent and press *Configure*. The *Settings* tab has its name, role
  label, Teams (comma separated), sandbox, persona, tools and standing files.
- **See its versions:** Configure → *History*. Tick two versions and press *Compare ticked*, or
  press *Go back to this version*.
- **Pause it:** Settings → Team → Agents → *Pause*. *Resume* lets it work again.
- **Send now:** Press *Send now* on one of your unread messages, or type and press ⌘/Ctrl+Enter while the agent is busy; it reads the queue in order, cutting the current step short if possible and discarding any unfinished reply, just as Stop does.
- **Write:** words you have not sent are still in the message field after a reload, for you only and in
  this browser, for up to thirty days; attached files are not kept. In an empty field, ↑ brings back
  your last message. A letter typed with the cursor nowhere goes there.

### In a chat

- `@name <message>` — give the message to that agent.
- `团队` (or `team`) — list who works here.
- A message that names nobody goes to the channel's default agent; in an organisation, a
  direct message goes to your own agent.

### From the command line

```
agentbox agents                      # list the agents
agentbox agent new <name> [description]
agentbox chat <agent> "<message>"    # talk to one agent from the terminal
```

## Where to see the result

- The sidebar: each agent's row shows `Running`, `Waiting for you: …`, or a `paused` tag.
- The chip beside Configure: `config v3`, or `config v3 · v4 next turn` while a new version waits.
- A task's detail on the Tasks tab: *Configuration vN*, the version the work ran on.
- The *Recap* under the main conversation, when you come back after five minutes or more: one or two
  sentences on where things stand, and the scheduled tasks that ended without your being told. Each
  one written is one small model call, for everybody in the conversation; nothing is written when
  nothing is new, and a person who may only read never causes one. Turn it off for yourself in
  Settings → Mine.

## Limits

- Teams: at most 5 per agent, each at most 24 characters, lowercase.
- An agent stays in the sandbox it was made in.
- To stop a turn that is running, use Stop; saving a new version does not stop it.

## Next

- [Approvals](approvals.md): what an agent may do without asking.
- [Skills](skills.md) and [memory](memory.md): what an agent knows.
- [Templates](templates.md): save an agent, or make one from a saved one.
