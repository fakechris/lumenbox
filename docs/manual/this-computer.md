<!-- doc: this-computer
     title: This computer
     family: manual
     status: current
     covers: this-computer
     audience: user
     updated: 2026-11-30
-->
# This computer

How to let an agent use folders on the Mac where the LumenBox app runs: read them, copy files in and out of its sandbox, and run a command you allowed.

## What it is

**This computer** (本机) is the Mac that runs the LumenBox app. When you are at that Mac, the
page calls it *this computer*. On a phone or another device, it uses the Mac's own name, such
as "Chris's MacBook Pro".

Your agents live in their sandbox. A **connected folder** is one folder on this computer that you
chose for one agent, so it can reach it from there:

- It is **read-only** until you allow changes. Allowing changes is a separate step, and you are
  asked once.
- It is for **that agent only**. A folder you connect for Ada is not available to Bob.
- Agents do not read **`.env` files, keys or certificates** inside it, and they say so when they
  skip one.
- Disconnecting a folder only ends the agent's access. The folder and its files stay on your Mac.

With a folder connected, the agent can:

- **Read it** — list it and read its files, without asking you.
- **Copy** — bring a file or folder into its sandbox, without asking you; copy one back into the
  folder. Into a read-only folder it asks you first, and replacing a file always asks, whatever
  the folder.
- **Run a command** in it — every command asks you first, unless you always allowed it. The card
  shows the command as typed, where it runs, what it can read and write, and which sites it can
  reach. The command runs under the Mac's own isolation: it reads only that agent's folders and
  what programs need to run, writes only in the folders it may change, and reaches only the sites
  you listed.

**Let agents use this computer** is one switch for all of it. When it is off, no agent reaches
this computer and your connected folders are kept.

## How to do it

### In the app

- **Turn it on:** Settings → This computer (本机), switch on *Let agents use this computer*.
- **Connect a folder:** in the agent's conversation, press **+** beside the message field and
  choose *Connect a folder on this computer…*; or in Settings → This computer, choose the agent
  and press *Connect a folder…*. In the system's folder window, choose the folder and press
  *Connect*. It is connected read-only, and appears as a chip above the conversation.
- **When the agent asks for a folder:** a card says what it needs it for. Press *Choose folder…*
  and pick it, or *Not now*.
- **Allow changes:** press the folder's chip, then *Can change*, and confirm. To go back, press
  *Read-only*.
- **Answer a command:** *Allow once*, *Allow for this session* (这次运行期间都允许), *Always
  allow…* or *Deny*. *Always allow…* offers two kinds: *this command* (exactly that text), or
  *commands starting with* its program and subcommand, such as `npm test`. The second never
  covers a command with `;`, `&&`, `|`, `$(…)` or a redirection; those can only be allowed by their
  exact text. Both are for this agent, in this folder, on this Mac.
- **Answer a copy:** into a read-only folder, *Allow once* (the folder stays read-only), *Allow
  changes to this folder*, or *Deny*. Replacing a file: *See the change*, then *Overwrite* or *Deny*.
- **Run commands in this folder without asking:** press the folder's chip, then *Run commands in
  this folder without asking*, and confirm. The card no longer appears for that agent's commands
  in that folder; everything else stays (the isolation, the folders, the sites, routines). The chip
  turns orange while it is on; *Turn off* in the same place ends it.
- **Remove an always-allowed command:** press the folder's chip, then *Remove* beside it.
- **Choose the sites commands reach:** Settings → This computer → *Sites commands on this
  computer can reach*: remove one with ×, or type a host (`example.com`, `*.example.com`) and
  press *Add*.
- **Disconnect:** press the folder's chip, then *Disconnect* (or *Disconnect* on its row in
  Settings). Its always-allowed commands and *without asking* end with it.

You connect folders, allow changes, set *without asking*, change the sites and use the switch only
in the app on this Mac, and an agent cannot connect a folder by naming its path.

### In a chat

You can answer a command's card from a chat or a phone like any approval (except *always*, which
needs the page). A folder an agent asks for is connected only in the app on this Mac; from a chat
or a phone you can only put the request aside.

### From the command line

- `agentbox host up <name> --repo <folder>[:ro]` still starts a native environment of its own,
  with the folders you name on the command line. That is separate from the app's list.
- The app's list is `~/.agentbox/this-computer.json`. Read it if you need to. Edit it only from
  the app.

## Where to see the result

- The chips above the agent's conversation: each folder, read-only or can change, grey with
  *offline* when this Mac is not online. A chip opens the folder's detail.
- In the conversation: each command, read and copy as a step, with the command as typed; after
  each card, one line saying what you allowed or refused, for how long, and who.
- Settings → This computer lists every connected folder with its agent, its always-allowed
  commands and whether it runs without asking, and the sites commands can reach.
- Settings → Audit records each change, naming the folder, not its full path.
- A routine that needed a command here says so in its run history (Automation), with a button to
  have the agent run it now in the conversation.

## Limits

- Agents reach this computer only while the app is open and the switch is on.
- Routines never run commands on this computer, because nobody is there to confirm them. They
  can run commands in the sandbox.
- A file over 10 MB, or a copy of more than 200 files or 50 MB, is refused; a command's output
  is cut at 200,000 characters, and it is stopped after 5 minutes.
- An agent with no folder connected cannot put up the "connect a folder" card; it asks you in its
  reply, and you use **+**.
- You cannot connect the whole disk, your whole home folder, a folder that holds sign-in
  credentials or keys, or LumenBox's own data folder.
- A folder under the temporary folder (`/tmp`) is writable to every command, by the isolation's
  own rules.
- The old *host commands* setting (Settings → Sandboxes) still works until 0.6. On upgrade its
  working directory became a folder the default agent can change.
- An organisation does not have this yet. When it does, your connected folders will stay on your
  own Mac, and an Admin will not see their paths, files or commands.

## Next

- [Approvals](approvals.md): how the cards and *always* work everywhere.
- [Sandbox](box.md): where agents work by default.
- [Automations](automations.md): routines, and why they run nothing on this computer.
