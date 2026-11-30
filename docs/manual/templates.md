<!-- doc: templates
     title: Templates
     family: manual
     status: current
     covers: template
     audience: user
     updated: 2026-11-29
-->
# Templates

Make an agent from a saved one, or save an agent so somebody else can make it.

## What it is

A **template** is a saved agent: its persona, skills, routines and conventions — never its
history, never the people it worked with. A template makes one new agent in a sandbox. Some
templates come with the app, you can make one from an agent of your own, and you can import one
somebody sent you. A **team template** makes several agents at once, as one team.

Importing a template is not a working agent: the new agent installs its recipe on its first
turn and then asks for what it needs. Check its chat for a "Before … can start" card that names
each missing secret or connector.

## How to do it

### In the app

The app opens in the new view. Press `+` on the first sandbox heading in the sidebar. It shows
three ways to make an agent: *A blank agent*, *From a template* and *Import a template file*.

- **Make an agent from a template:** press *From a template*. Type in *Find a template…* to
  narrow the list, or press a field of work above it. Each row says what the template brings:
  its skills, its routines and what it needs connected. Your own templates come first. Press
  *Create*.
- **Make a team:** a row marked *Team template* lists who is on the team and what its members
  need connected. Its button says how many agents it makes.
- **When a connector is missing:** the agents are made anyway. The panel stays open and says,
  for each new agent, which connector is missing and which routines do not run yet. Press
  *Open Settings → Connectors* to connect it, or *Open the conversation* to go on. When nothing
  is missing the conversation opens at once.
- **Use one somebody sent:** press *Import a template file*. Choose a `.json` or a `.zip`
  file, or paste the template and press *Read it*. The app shows what the template holds; press
  *Import* to make the agent. Nothing is made before that.
- **Share an agent:** open the agent and press its name at the top of the chat to open its
  settings. Open *Make a template of it* and press *Ask … to draft one*. The agent writes the
  draft in its chat; when it is staged, the same section shows it with a *Download* link.

The classic view still has the template dialog. Press *Back to the classic view* at the bottom
of the sidebar to reach it (and *Back to the new view* to return):

- **Stamp one:** press *Templates* at the bottom of the sidebar. Choose the sandbox under *Stamp
  into*, find a template under *Templates* (type in *filter* to narrow the list), and
  press *Preview* to read it or *Stamp* to make the agent. To stamp a shared one, press
  *Paste or link…* in the same dialog and paste the template or its link into the form it
  opens.
- **Share an agent:** open Configure on the agent and press *Ask it to draft a template*.

### In a chat

There is no template command in a chat. A template's agent answers in a chat like any other
agent, once a channel names it or you address it with `@name`.

### From the command line

These talk to the running app:

```
agentbox template import <path> [--name <name>]              # make an agent from a template file, directory or zip
agentbox template share <agent>                              # ask the agent to draft a template of itself
agentbox template download <agent> [-o <path>] [--dir] [--zip]  # save the latest staged template
```

## Where to see the result

- The sidebar: the new agent appears in the list, in the sandbox you chose.
- The new agent's chat: its first turn installs the recipe and asks its questions.
- The agent's settings → *Make a template of it* (Configure → *Share as template* in the classic
  view): the latest staged template and its download link.

## Limits

- A template carries no history and no people; the new agent starts with only what the
  template holds.
- A template that needs a connector or a secret waits for it. The work starts by itself once
  it is in place.
- The name is the template's own; if an agent in that sandbox already has it, a number is added.
- A template directory or zip holds text only: at most 2,000 entries, 256 KiB a file and 2 MiB in
  all. A symbolic link, an encrypted or zip64 archive, or a path that leaves the folder is
  refused, and hidden files are left out. `download --dir` will not write into a folder that is
  not empty.
- The page imports a file of up to 700 KB. Import a larger one from the command line.

## Next

- [Agent](agent.md): configure the agent you made.
- [Skills](skills.md): what a template's skills are.
- The [templates reference](reference-templates.md): every template and team template that comes with the app, and every connector.
