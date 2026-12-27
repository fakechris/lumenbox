<p align="center">
  <img src="assets/app-icon/png/lumenbox-256.png" width="88" alt="LumenBox">
</p>

<h1 align="center">LumenBox</h1>

<p align="center">
  An AI team that works on computers you control and brings back results you can check.
</p>

<p align="center">
  English · <a href="README.zh.md">简体中文</a> ·
  <a href="https://github.com/fakechris/lumenbox/releases/latest">Download for Mac</a> ·
  <a href="docs/37-onboarding.md">Get started</a> ·
  <a href="docs/manual/README.md">Manual</a>
</p>

LumenBox is a self-hosted workspace for people who want to delegate work to AI agents.
You can start with one agent on your Mac, give it a Linux desktop with a browser and a shell,
and come back to the files it made. Agents can bring in teammates, run recurring tasks
and ask you for decisions in the conversation where you started.

**Our goal is to make it practical to hand over a job and walk away.** When you come back,
you should be able to tell what changed, what still needs you and where to pick up.

## A Friday report, from request to review

> Every Friday, compare this week's orders with last week's. Put the three biggest changes
> in a one-page brief. Link each figure to the source spreadsheet. Show me the draft
> before it goes to the team.

You know what you need by Friday. The agent can choose how to get there.

- **One agent owns the reply.** It can write a script to compare the sheets or ask
  another agent to check an unusual number. You can open that side conversation
  without losing your place in the main one.
- **You get a decision you can make.** Suppose one region's sheet is missing. The agent
  can finish the other comparisons and ask whether to wait or publish a partial report.
  That choice belongs to you.
- **You can check the result.** Open the brief, follow a figure back to its source and
  send it back for a revision. If you later approve sending and the connection drops,
  the next question is whether the team received it. Sending another copy can wait.

The last point is a design rule we care about. Writing a file, sending it and knowing
it arrived are three different things. A useful agent should tell you which it can prove.

What about next Friday? The team can keep the definition of a completed order in
[shared memory](docs/manual/memory.md) and the comparison procedure in a
[skill](docs/manual/skills.md). Your approval to send this week's report applies to
this report. Next week's draft still comes to you.

## How we divide responsibility

| Who | What they decide |
| --- | --- |
| You | The outcome, the resources available, which decisions to reserve and when to stop. |
| The agent | How to approach the work, which tools to use, when to delegate and how to try another approach. |
| LumenBox | Which actions the current permissions allow, what the system actually observed and which records are available for review or recovery. |

**As models get better, they should need less direction about how to work. As the stakes
rise, you should expect better evidence of the result.** This distinction shapes what
we put in code and what we leave to agents.

- **Set the boundary, then let the agent choose its tools.** Choose the sandbox and the accounts
  available there. Separate desktops in one sandbox can still share files and
  processes. Use separate sandboxes when the work needs separate access.
- **Make it easy to step in and step out.** Watch a desktop, take the controls to
  complete a step yourself, then hand it back. For example, you can finish a sign-in
  yourself and let the agent continue with the export.
- **Keep the original request in view.** A tool call shows activity. To judge progress,
  start with what you asked for and inspect the [result and work record](docs/manual/tasks-and-records.md).
  If an action's effect is uncertain, check it before repeating it.

Read [the design of LumenBox](docs/89-thesis.md) or the [principles we use in reviews](docs/132-design-principles.md).

## Getting started

For a local desktop setup you'll need an **Apple Silicon Mac**, a model provider API key
and [Docker Desktop](https://www.docker.com/products/docker-desktop/) or [OrbStack](https://orbstack.dev/).

1. Download the arm64 DMG and `SHA256SUMS` from the [latest release](https://github.com/fakechris/lumenbox/releases/latest).
   Verify the download and move LumenBox to Applications. Public builds are ad-hoc signed
   and unnotarized. See the [first-open instructions](docs/37-onboarding.md#1-install-the-app) if macOS blocks the app.
2. Choose **Personal machine**. In **Settings → Model**, choose a provider and enter your key.
3. Start the sandbox. The first start downloads the Linux image. You can also
   [connect a machine you already run](docs/37-onboarding.md#3-getting-a-sandbox).
4. Give your agent a small job you can verify. Try the example below, then open the file
   in **Files** and check the arithmetic.

> Create orders.csv with three orders for 12, 18 and 25 units. Calculate the total
> from the saved file, then give me the file and your answer.

The total should be **55**. Once you're comfortable with a single request, try
[setting up a recurring task](docs/manual/automations.md).

**Where your data goes.** You choose where to run LumenBox and its sandboxes.
Your configured model provider receives the context sent for inference, which can
include messages, recalled [memory](docs/manual/memory.md) and tool results.
Check what an agent can access before connecting a work account.

## Command line

With the CLI installed, run `lumenbox --help` to see the available commands.
From a source checkout with dependencies installed, use `npm run lumenbox -- --help`.
See the [operator's guide](docs/38-operators-guide.md) for setup and compatibility.

## Ways to use LumenBox

| I want to… | Start here |
| --- | --- |
| Work from Feishu, DingTalk or Telegram | [Connect a chat app](docs/37-onboarding.md#5-talking-to-it-from-a-chat-app) |
| Give a coding assistant access to my agents | [Connect through MCP](docs/33-mcp-face.md) |
| Choose where agents run | [Sandboxes and desktops](docs/manual/box.md) |
| Run a shared installation for an organisation | [Operator's guide](docs/38-operators-guide.md) · [Enterprise guide in Chinese](docs/125-enterprise-user-guide.md) · [Kubernetes](deploy/kubernetes/README.md) |
| Understand the implementation | [Architecture](docs/113-system-overview.md) · [Resource boundaries](docs/130-box-authority.md) · [Security](docs/10-security-backlog.md) |

## Project status

LumenBox is in active development. The interface is available in English and Chinese. The desktop
installer targets Apple Silicon Macs and the Linux sandbox image supports arm64 and amd64.
This page follows `main`. See the [release notes](docs/releases/) for what's in your version.

Issues and pull requests are welcome. A useful starting point is a real request,
the outcome you expected and what you could verify. See the [design index](docs/INDEX.md)
for the decisions behind the code.

## License

GPL-3.0.

Bundled dependencies retain their own licenses, including markdown-it (MIT),
@a2ui/web_core and @a2ui/lit (Apache-2.0), and lit (BSD-3-Clause).
