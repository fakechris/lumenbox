<!-- doc: 37-onboarding
     title: Getting started, every way in
     family: guide
     status: current
     updated: 2026-12-01
-->
# 37 — Getting started, every way in

What a person does on day one, path by path. The README says the short version; this is the
whole of it. The command is `lumenbox`. Existing scripts can keep calling `agentbox`.
Each word for a thing you meet here (sandbox, agent, channel, team, task) means one thing, and
[the glossary](glossary.md) says what. This page is the quickstart; [the manual](manual/README.md)
has a page for each thing you meet afterwards — what it is, and how to use it from the app, a
chat and the command line.

For the personal edition, see the [step-by-step Chinese walkthrough](124-personal-onboarding.md).

## What you need

- **An Apple Silicon Mac** for the app. Current releases do not ship Intel Mac, Windows,
  or Linux desktop installers.
- **A model key.** Any of the built-in providers (Anthropic, MiniMax, DeepSeek, Kimi, GLM,
  OpenAI, OpenRouter, SiliconFlow, and the OpenAI-compatible endpoints). One key is enough; the Settings page lists them.
- **A sandbox** — one Linux computer the agents work in, with a desktop, a browser and a shell.
  Three ways to get one, below. You need at least one.

## 1. Install the app

On an Apple Silicon Mac, download the arm64 DMG (or ZIP) and `SHA256SUMS` from the same
[official GitHub release](https://github.com/fakechris/lumenbox/releases). Check the download's
SHA-256 against the published value before opening it. A match checks the file, not whether
Apple trusts the developer. Open the DMG or extract the ZIP, then drag LumenBox to Applications.

**First open.** The public packages are ad-hoc signed and not notarized. Gatekeeper can block
a browser-downloaded copy, including a newly downloaded upgrade.

- **Personal Mac:** If macOS offers approval for this app, see [Apple's guidance on opening apps safely](https://support.apple.com/en-us/102445).
  Approval is not guaranteed. If macOS reports damage or malware, do not open the app.
- **Managed Mac:** Check with your IT administrator for an approved installation. If device policy
  blocks LumenBox, stop; do not change security settings or remove quarantine attributes.

When LumenBox opens, it shows a window on `http://127.0.0.1:7777` and sits in the menu bar;
closing the window keeps the sandbox running.

## 2. First run: what this machine is for, then the two things it asks for

**Before anything is created, the app asks what this machine is for** (INV-1696, docs/96 §3):

- **Personal machine** (个人的机器) — a personal installation and this computer's Docker sandbox,
  both yours alone as the Owner. What follows below.
- **Personal + organisation** (个人 + 组织) — the same, then Settings → Organisations opens so
  you can join an organisation that runs elsewhere (its address or an invite link). Your local
  sandboxes are never offered to it.
- **Organisation node** (组织的节点) — no personal installation; the machine becomes a node of
  one organisation (INV-1697). Enter the organisation's address (and a node name, the host name by
  default), then sign in to the organisation as one of its Admins with Feishu or DingTalk — no code
  to type. The organisation issues the node credential, which the app keeps in the keychain
  ("LumenBox node"), and the app starts `lumenbox node run` in `userData/node`: the machine's Docker
  sandbox (`<name>-docker`) and its native environment (`<name>-native`) register with the organisation.
  A member who is not an Admin cannot enrol a node. The native environment joins with nobody in
  it; an Admin opens it in Settings → Sandboxes → Nodes, which is refused while its shell is not
  running inside the OS sandbox (INV-1700). The sandboxes listen on the address in
  `AGENTBOX_NODE_ADVERTISE` (a network the node and the organisation share, such as a tailnet),
  loopback otherwise. Revoking the node there stops its sandboxes; the app then says it was revoked.
  On a Mac that runs a business desktop application, the node can open the machine's own screen
  to the `computer` tool (INV-1707): start the app with `AGENTBOX_NODE_SCREEN=1` (or run
  `lumenbox node run --screen`), and in System Settings → Privacy & Security give the app that
  starts the node **Screen Recording** and **Accessibility**. LumenBox reads both and never asks for
  them: until they are granted every screen action is refused with PERMISSION_DENIED and nothing is
  sent. The screen is desktop 1 of the native environment, one agent at a time; every click, key or
  text an agent sends there asks a person first, a takeover pauses it at the next input, and stopping
  the node sends nothing more. Settings → Sandboxes → Nodes marks the sandbox "its own screen is open".

The answer is kept in the app's own data directory (`machine.json` in Electron's userData, e.g.
`~/Library/Application Support/LumenBox/`), not under `~/.agentbox`: a node has no `~/.agentbox`.
Settings → This machine (本机) shows it afterwards. There you can switch between personal machine
and personal + organisation (joining an organisation does it too; going back disconnects every
organisation). A personal machine and an organisation node never turn into each other: that is a
reinstall, or another machine. An app upgraded from an earlier version is not asked: it already
has a personal installation, so it is recorded as a personal machine, or personal + organisation
if it had joined one.


*The page also shows a four-step card — a sandbox, your first agent, a channel, your first piece
of work — which disappears when all four are done and comes back from the `?` button. Each
step names the command that does the same thing, for an installation running on a server
where there is nothing to click (INV-542).*

The Settings dialog opens by itself with a welcome note. It wants:

1. **A provider and a key.** Pick one, paste the key, Save. Keys live in
   `~/.agentbox/config.json`, readable only by you, never inside the sandbox.
2. **A sandbox.** The *Sandbox* section shows whether one is running and offers to start one. Which of
   the three paths applies to you is the next section.

Everything else — agents, chat channels, skills — has defaults and can wait.

## 3. Getting a sandbox

### 3a. Docker on this Mac (the default)

Install [Docker Desktop](https://www.docker.com/products/docker-desktop/) or
[OrbStack](https://orbstack.dev/) and start it. Back in LumenBox Settings, press *Start the
sandbox*. The first time, it pulls `fakechris/lumenbox:<version>` from Docker Hub — the same version
as the app — which takes a few minutes. Then it starts one container named `agentbox-box`,
and the page turns green when the desktop inside it is up. Nothing else to configure; the
sandbox is only reachable from this machine.

From a checkout of this repository you can build that image yourself instead of pulling it:
`npm run build:image`. `npm run push:image` publishes `fakechris/lumenbox:<version>` and
`fakechris/lumenbox:latest` (it needs `docker login`). An image already on the machine is used as
it is; a pull only happens when the version tag is absent.

The Sandbox section says which of the three situations you are in before you press anything:
no `docker` command on this machine (it names Docker Desktop and OrbStack, with links),
Docker installed but its engine not answering (start it and press again), or the engine
fine and only the container missing. `docker version` in a terminal is the same check.

**On a network where Docker Hub is slow or unreachable.** The pull can come from a mirror
instead: Settings → Sandbox has an *image override* — a full `registry/repo:tag` reference —
saved to `~/.agentbox/config.json` as `boxImage` (empty again means the release default).
`AGENTBOX_IMAGE` in the environment still wins over it, and configuring Docker Desktop's own
*registry-mirrors* is the other way to the same effect. A pull that fails says which kind of
failure it was: the registry answered *no such image* (update the app — a just-released
version can race its image), or the registry never answered (network; set the mirror).

**Updating the sandbox.** A new app version usually expects a new sandbox image. The app notices, and
Settings → Sandboxes says *an update is available*. *Apply update* waits for work in progress to
finish, then recreates the sandbox on the new image. What agents made and your browser logins stay:
they are on volumes, not in the sandbox. Anything written elsewhere in the sandbox does not stay. If the
new sandbox does not work, it goes back to the image it had. *Reset the sandbox…* is different. It starts
an empty sandbox and deletes what agents made and every login, so it asks for the sandbox's name.

### 3b. Docker on another machine

If you keep Docker on a server (a NAS, a homelab sandbox, a cloud VM), point the app at it the way
you would point `docker` itself: set `DOCKER_HOST` (for example
`ssh://you@server`) or make a `docker context` and select it, then start LumenBox. The sandbox
runs there; the desktop is streamed to your app over that connection. The operator's guide
(docs/38, "Putting the sandbox on another machine") has the details and the ports.

### 3c. A sandbox somebody else runs — including a Grok Bot's

LumenBox can drive a sandbox it did not start, as long as that sandbox runs the LumenBox daemon and
you can reach it over a private network. Two cases:

- **A Grok Bot sandbox.** Open the *LumenBox Bridge* template —
  https://x.ai/bot/U8xEPyVxQHL_JznVhVotB — and press *Add to Grok Bot*. The Grok Bot it creates
  prepares its own sandbox: joins your Tailscale network (it sends you the login link), installs the
  daemon on a desktop of its own, and tells you exactly what to paste into LumenBox → Settings →
  Sandboxes → Attach. Nothing of the Grok bot's own desktop or files is touched. docs/35 is the whole
  story.
- **Any Linux machine you have a shell on.** Run the same installer there yourself:

  ```
  mkdir -p ~/.lumen/bin && curl -fsSL https://github.com/fakechris/lumenbox/releases/latest/download/lumen-bridge.sh -o ~/.lumen/bin/lumen-bridge.sh && chmod +x ~/.lumen/bin/lumen-bridge.sh
  ~/.lumen/bin/lumen-bridge.sh check
  ~/.lumen/bin/lumen-bridge.sh tailscale     # joins your tailnet with Tailscale SSH on
  ~/.lumen/bin/lumen-bridge.sh install       # daemon + a desktop at :10 + a token
  ~/.lumen/bin/lumen-bridge.sh connect-hint  # what to paste into LumenBox
  ```

  It needs Debian/Ubuntu with `apt`, `sudo` for the Tailscale install, and Node 22 on the sandbox.

An attached sandbox appears in Settings → Sandboxes beside the Docker one. Agents are created *into* a
sandbox and stay there; each sandbox keeps its own desktops, skills and memory.

## 4. Your first agent, your first message

The app ships a small starter team (Ada coordinates; Bob and Vic help). Type in the team chat.
Ada replies first, then works — you can watch her desktop in the *Desktop* tab and take the
mouse yourself at any time. Ask for something real: "open the news site and summarise the
front page", "clone this repo and run the tests". A first-run cue tells each new agent to say
hello and ask one question.

A **team** is a label that lists agents together; an agent can be on several. A **team template** is a
catalog entry in the New agent form that adds several agents in one step, as one team. The
agent that answers a message naming nobody is the channel's **default agent**.

## 5. Talking to it from a chat app

Settings → Channels connects Feishu (飞书) or DingTalk (钉钉): paste the app credentials from
that platform's developer console (docs/38 "Feishu app configuration" walks through the
console side). After that, a message in the chat is a message to the agent, replies come back
in the thread, files go both ways, and long jobs show a card that updates while they run.

## 5a. A supervisor, if you want one

Settings → Supervision. The watchdog there is already on. It tells you when work stops moving,
or when a goal the system stopped has nobody looking at it. The supervisor is optional: another
model that starts a goal for you and watches it to the end. The first time you open the tab, a
five-step guide walks you through it:

1. What it can and cannot do.
2. Choose a model and test it. The guide saves a key for that provider only, if it has none.
3. Choose the agent that does the work, and set the budget and limits. The guide shows the most
   a run can cost.
4. Write the first goal as what done looks like. Three examples are offered.
5. Confirm and start, then watch the supervisor's first moves live.

The guide keeps its place if you leave it. Starting a run creates a task on your board, and both
the supervisor's model and the agent's model spend.

## 6. When something is wrong

- **"It did not react to my message."** In a Feishu group, the reply is a thread under your
  message — collapsed until you open it. Look there first. If there is truly nothing, read
  `~/Library/Logs/LumenBox/server.log`: a `catch-up looked at …` line every five minutes means
  the channel is being checked; `replaying …` means a message the socket missed was picked up.

- **The page says the sandbox is unavailable.** If something outside LumenBox stopped it (a
  `docker stop`, an engine restart), LumenBox starts it again within a minute, tells admins,
  and lets agents whose turns it stopped go on. A sandbox you stopped with `lumenbox box down`
  stays stopped. To start it yourself: Settings → Sandbox → Start; or `lumenbox box up` in
  a terminal (the CLI is `dist/cli.js` inside the app bundle, or `npm run lumenbox --` from a
  checkout).
- **Docker is fine but the desktop never comes up.** `lumenbox box status` prints the
  container's state, ports and health, and `lumenbox box logs` what it printed; docs/38
  "The desktop" says what each part is.
- **The agent says it has no key.** Settings → provider; keys are per installation, and a
  restart applies them.
- **An attached sandbox went away.** It has to be reachable on the network you attached it over
  (Tailscale, a tunnel); Settings → Sandboxes shows the last error. A Grok sandbox after a reboot:
  tell that Grok Bot "把 LumenBox 桥拉起来".

## 7. Uninstalling

Quit the app; `docker rm -f agentbox-box` and `docker volume rm agentbox-work agentbox-home`
if you want the sandbox's files gone; delete `/Applications/LumenBox.app` and `~/.agentbox` (the
configuration, transcripts and memory — that is the part you might want to keep).
