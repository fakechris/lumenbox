<!-- doc: box
     title: Sandbox
     family: manual
     status: current
     covers: box
     audience: user
     updated: 2026-12-14
-->
# Sandbox

The sandbox your agents work in: how to get one, watch it, and take it over.

## What it is

A **sandbox** is a Linux environment with a desktop for each agent, a browser, a file manager and a
shell. The default sandbox runs in Docker on your own machine; you can also attach a sandbox that runs
somewhere else. An agent lives in one sandbox, and its memory, files and logins stay there.

A running sandbox is not an agent at work: the sandbox can be up while every agent is idle. Check it in
the sidebar, where the footer shows the sandbox and each agent's row shows what that agent is doing.

## How to do it

### In the app

- **Start the sandbox:** Settings → Sandboxes → *Start the sandbox*. The first start pulls the image, which
  is hundreds of megabytes.
- **Update the sandbox:** Settings → Sandboxes shows an available image update at the top. Choose
  *Apply update* to wait for the agents to finish their work before updating.
- **Personal Kubernetes sandboxes** can be updated by their owner or an organisation admin. In Settings → Sandboxes,
  choose *Update sandbox* on the relevant sandbox and compare the current image with the organisation image.
  If an agent or background job is active, retry when it finishes. Confirming briefly disconnects the desktop.
  Files, settings and agents stay in place. If verification fails, the server tries to restore the previous image.
  If the sandbox remains unavailable, choose *Restore or retry*.
- **Add a sandbox:** press `+ box` in the sandbox bar at the top, or Settings → Sandboxes → *Attach* to
  drive a sandbox on another machine.
- **Watch an agent:** pick the agent, then open the *Desktop* tab on the right.
- **Take over:** press *Take over* on the Desktop tab to use the mouse and keyboard yourself.
  Press *Hand back* when you are done.
- **Copy and paste text:** click inside the desktop and press Ctrl+V (⌘+V on Mac) to paste.
  Select text on the desktop and copy it with Ctrl+C (⌘+C on Mac) to put it on your own clipboard.
  In the terminal, use Ctrl+Shift+C or Ctrl+Insert to copy; Ctrl+C interrupts the running command.
  If the desktop says the text is on the sandbox's clipboard, press Shift+Insert or right-click
  and choose *Paste* in the sandbox. Update the sandbox to paste directly. On a touchscreen,
  use the desktop's *Copy* and *Paste* buttons. If clipboard access is blocked, use the embedded
  desktop's manual *Send in* and *Fetch its clipboard* controls.
- **Recall a terminal command:** in the sandbox's Terminal, use Up and Down to browse your
  shell history, including commands run in a previous terminal in the same sandbox.

### In a chat

- `桌面` (or `desktop`) — the agent replies with a link to its live desktop, to watch or take over.
- `屏幕` (or `screen`) — a still picture of the desktop as it is now. No turn runs.

### From the command line

```
agentbox box up            # start the box and wait for its desktop
agentbox box status        # container state, ports and health
agentbox box list          # every box, and which agents live in it
agentbox box attach <name> <url> --token-file <file>
agentbox box down          # stop it; it stays stopped until you start it
agentbox box rebuild       # a new container on the same image; work and logins kept
agentbox box shot out.webp # save a screenshot of the desktop
```

**Rebuild the sandbox** when an agent broke its system — a failed `apt install`, a removed library —
or it misbehaves in a way a restart does not fix. `agentbox box rebuild` first says what it keeps and
what it loses, and what it found that would be lost, then stops; run `agentbox box rebuild --yes` to go
ahead. It makes a new container from the image the sandbox runs now and keeps its two volumes: the work
folder (`/home/box/work`) and `/home/box/.config`, where the browser logins are. Everything else is back
to the image. It refuses while a background job is running in the sandbox. There is no button for it
in the app; *Apply update* only appears when a new image is available.

## Where to see the result

- The sidebar footer: `sandbox online` or `sandbox unavailable`, and how many sandboxes are up.
- The sandbox bar: one tab per sandbox, with a green dot when it is connected.
- Settings → Sandboxes: every machine, and the last error of an attached sandbox.

## Limits

- An agent's sandbox is chosen once. To work on another sandbox, make a new agent there.
- The local sandbox needs Docker Desktop or OrbStack. The first start can take 10 to 40 minutes.
- A team sandbox is shared: everyone who can open it can see its screen and read its files. Do not
  sign in to your own accounts on it.
- What agents install lands in the work folder by default, so it survives a rebuild: Python virtual
  environments made with `uv`, packages from `npm install -g`, and the package caches. What they
  install with `apt` or `sudo` is in the image layer and is gone after a rebuild or an update. The
  image carries Python with `uv`, and Node with `npm`; no Go or Rust.
- The sandbox comes with two coding engines an agent can hand repository work to: opencode and pi.
  Claude Code and MiniMax Code are not in it until someone asks: the agent asks you first, then
  installs the pinned version into the work folder, where it survives a rebuild and an update. Your
  model is inherited by default. Under Settings, a named custom model’s endpoint options let you
  authorize all agents to send work to it. A new delegation can select that profile independently
  of the engine and fallback list. An external relay or attached sandbox cannot use this selection.
  Existing sessions keep their original destination. A sandbox on an older image keeps the engines it
  had. If an earlier task named an engine the updated sandbox does not have yet, the task stays in
  the record and is not rerun on another engine; ask the agent to install that engine and continue.
- If something outside LumenBox stops the local sandbox, LumenBox starts it again. A sandbox you stopped with
  `agentbox box down` stays stopped.

## Next

- [Agent](agent.md): who works in the sandbox.
- [Channels](channels.md): how people reach the agents.
- [docs/37](../37-onboarding.md) §3: three ways to get a sandbox.
