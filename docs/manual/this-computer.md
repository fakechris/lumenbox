<!-- doc: this-computer
     title: This computer
     family: manual
     status: current
     covers: this-computer
     audience: user
     updated: 2026-11-30
-->
# This computer

How to let your agents use folders on the Mac where the LumenBox app runs, and how to see which folders they can use.

## What it is

**This computer** (本机) is the Mac that runs the LumenBox app. When you are at that Mac, the
page calls it *this computer*. On a phone or another device, it uses the Mac's own name, such
as "Chris's MacBook Pro".

A **connected folder** is one folder on this computer that you chose for one agent:

- It is **read-only** until you allow changes. Allowing changes is a separate step, and you are
  asked once. Even then, an agent asks you every time before it overwrites or deletes a file.
- It is for **that agent only**. A folder you connect for Ada is not available to Bob.
- Agents do not read **`.env` files, keys or certificates** inside it.
- Disconnecting a folder only ends the agent's access. The folder and its files stay on your Mac.

**Let agents use this computer** is one switch for all of it. When it is off, no agent reaches
this computer and your connected folders are kept. When it is on, the app runs this computer's
native environment for your agents. That environment stops when you quit the app.

## How to do it

### In the app

- Open Settings → This computer (本机).
- **Turn it on:** switch on *Let agents use this computer*.
- **Connect a folder:** under *Connected folders*, choose the agent and press *Connect a
  folder…*. In the system's folder window, choose the folder and press *Connect*. It is
  connected read-only.
- **Allow changes:** press *Allow changes* on the folder's row, then *Allow changes* again in the
  question below it. To go back, press *Make read-only*.
- **Disconnect:** press *Disconnect* on the folder's row.

You can connect folders, allow changes and use the switch only in the app on this Mac. They are
not on a browser page, on a phone or in a chat, and an agent cannot connect a folder by naming
its path.

### In a chat

Nothing. A folder is connected only in the app on this Mac.

### From the command line

- `agentbox host up <name> --repo <folder>[:ro]` still starts a native environment of its own,
  with the folders you name on the command line. That is separate from the app's list.
- The app's list is `~/.agentbox/this-computer.json`. Read it if you need to. Edit it only from
  the app.

## Where to see the result

- Settings → This computer lists every connected folder, with its agent and *Read-only* or
  *Can change*. On a phone or another device, the same page says whether the Mac is online and
  when it was last online.
- Settings → Audit records each change: connected, mode changed, disconnected and the switch
  turned on or off. It names the folder, not its full path.
- The native environment's own output is in `~/Library/Logs/LumenBox/this-computer.log`.

## Limits

- Agents reach this computer only while the app is open and the switch is on.
- If the native environment keeps stopping, the app tries again 5 times. Then it stops trying
  and the page says why. Turn the switch off and on, or open the app again, to try again.
- If this Mac's system isolation is not available, the native environment does not start and
  the page says so.
- You cannot connect the whole disk, your whole home folder, a folder that holds sign-in
  credentials or keys, or LumenBox's own data folder.
- Routines never run commands on this computer, because nobody is there to confirm them. They
  can run commands in the sandbox.
- This version keeps the list and runs the native environment. The tools an agent uses to read,
  copy and run things in a connected folder come in a later release.
- An organisation does not have this page yet. When it does, your connected folders will stay
  on your own Mac. An Admin will not be able to see their paths or connect folders for you.

## Next

- [Sandbox](box.md): where agents work by default.
- [Approvals](approvals.md): what an agent asks you before it acts.
- [Automations](automations.md): routines, and why they run nothing on this computer.
