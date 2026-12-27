<p align="center">
  <img src="assets/app-icon/png/lumenbox-256.png" width="88" alt="LumenBox">
</p>

<h1 align="center">LumenBox</h1>

<p align="center"><strong>A self-hosted workspace for AI agents, from a personal Mac to an organisation.</strong></p>

<p align="center">
  <a href="https://github.com/fakechris/lumenbox/releases/latest"><img src="https://img.shields.io/github/v/release/fakechris/lumenbox" alt="Latest release"></a>
  <a href="https://github.com/fakechris/lumenbox/actions/workflows/ci.yml"><img src="https://github.com/fakechris/lumenbox/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI on main"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0-blue" alt="GPL-3.0"></a>
</p>

<p align="center">
  English · <a href="README.zh.md">简体中文</a> ·
  <a href="https://github.com/fakechris/lumenbox/releases/latest">Download for Mac</a> ·
  <a href="https://github.com/fakechris/lumenbox-ios">iOS client</a> ·
  <a href="https://github.com/fakechris/lumenbox-android">Android client</a> ·
  <a href="#for-organisations">For organisations</a> ·
  <a href="docs/manual/README.md">Manual</a> ·
  <a href="docs/113-system-overview.md">Architecture</a>
</p>

LumenBox gives AI agents a Linux desktop, a browser and a shell on infrastructure you control.
Delegate work from the app or a chat channel, inspect the files and actions behind a result,
and take over the desktop when a step needs you.

Run it [on your Mac](#quick-start) with your choice of model provider, or
[deploy a shared service](#for-organisations) with individual sign-ins, shared skills,
usage budgets and an audit trail.

![A request and a regional order comparison in the LumenBox workspace, using sample data](assets/screens/workspace-en.png)

## What you can do

| Workflow | How it works |
| --- | --- |
| [Delegate a project](docs/manual/tasks-and-records.md) | Ask one agent to coordinate the work. Open a teammate's task alongside your conversation, review the files and send back revisions. |
| [Work on a remote desktop](docs/manual/box.md) | Watch the agent use a browser. Take the controls to sign in or demonstrate a step, then hand the desktop back. |
| [Automate recurring work](docs/manual/automations.md) | Run a brief on a schedule or trigger a task from a webhook or matching message. Open an individual run to check its outcome. |
| [Reuse a team's methods](docs/manual/skills.md) | Package a procedure in a skill. Keep facts and their sources in editable [memory](docs/manual/memory.md). |
| [Connect existing tools](docs/manual/channels.md) | Reach agents from Feishu, DingTalk or Telegram. Use [MCP](docs/33-mcp-face.md) to delegate work from a coding assistant and retrieve the result. |

## For organisations

A shared installation gives employees a common service with individual identities.
Members can work in personal sandboxes and collaborate in shared ones. An administrator's
role alone grants no access to a member's private desktop, conversations, files or memory.

The **admin console** at `/admin` brings access, operations and usage together.

| Area | Controls |
| --- | --- |
| Access | Invite members or activate people from a connected directory. Manage roles, delegate administrative duties and revoke sessions. |
| Resources | Manage model providers, review sandbox ownership and set quotas. Sync published skills to member sandboxes. |
| Operations | Review active agents and scheduled work. Pause future triggers or stop a current run. Filter and export audit records. |
| Usage | Inspect usage by model, agent or work item. Set optional daily token budgets for the organisation, a department or an individual. |
| Offboarding | Preview affected sandboxes, agents and routines. Assign a recipient or retain a sandbox for later. Track the transfer and sign-in cleanup. Review third-party credentials separately. |

Daily budgets are **off by default**. Administrators can choose alerts alone or block
the next model call once a limit is reached. Usage includes cached tokens and resets
on the server's calendar day.

![Organisation usage and budget controls with sample members](assets/screens/budgets-en.png)

[Organisation setup](docs/109-organisation-onboarding.md) ·
[Admin permissions and audit](docs/111-organisation-administration.md) ·
[Kubernetes deployment](deploy/kubernetes/README.md) ·
[Enterprise pilot guide in Chinese](docs/125-enterprise-user-guide.md)

## Design principles

**Give agents latitude over methods. Require stronger evidence as the stakes rise.**
The person defines the outcome and the limits. The agent chooses tools and collaborators.
LumenBox checks access to resources and keeps the records needed to review or resume work.

Consider the weekly brief above. The agent can reuse last week's comparison method.
If you asked to review each draft, last week's approval covers only last week's report.
If the connection drops during delivery, the saved draft proves it was written.
Check for a receipt before sending another copy.

[Design rationale](docs/89-thesis.md) · [Review principles](docs/132-design-principles.md) · [Sandbox authority](docs/130-box-authority.md)

## Quick start

### macOS

1. Download the **Apple Silicon** DMG and `SHA256SUMS` from the [latest release](https://github.com/fakechris/lumenbox/releases/latest).
   Verify the file and drag LumenBox to Applications. Public builds are ad-hoc signed and
   unnotarized. See [first-open instructions](docs/37-onboarding.md#1-install-the-app) if macOS blocks the app.
2. Choose **Personal machine**, then configure a provider and API key in **Settings → Model**.
3. Start a sandbox with [Docker Desktop](https://www.docker.com/products/docker-desktop/) or
   [OrbStack](https://orbstack.dev/), or [connect another machine](docs/37-onboarding.md#3-getting-a-sandbox).
4. Ask your agent to create a CSV with three orders for 12, 18 and 25 units, then calculate
   the total from the saved file. Download it from **Files** and check that the total is **55**.

### From source

With Git and Node.js 22.18 or later, build the CLI and inspect its commands.

```sh
git clone https://github.com/fakechris/lumenbox.git
cd lumenbox
OPENUI_TELEMETRY_DISABLED=1 npm ci
npm run build
node dist/cli.js --help
```

With the CLI installed, use `lumenbox --help`. See the [operator's guide](docs/38-operators-guide.md)
for configuration, remote sandboxes and compatibility.

## Data and security

You choose where to host the service and its sandboxes. Your model provider receives
the context sent for inference, which can include messages, memory and tool results.
Desktops in one sandbox can share files and processes. Use separate sandboxes for work
that requires isolation.

[Threat model](THREAT_MODEL.md) · [Report a vulnerability privately](SECURITY.md)

## Contributing and license

This README follows `main`. Check the [release notes](docs/releases/) for your installed version.
For an issue or pull request, describe the original request, expected outcome and what you
could verify. The [design index](docs/INDEX.md) explains the decisions behind the code.

LumenBox is licensed under [GPL-3.0](LICENSE). Bundled dependencies retain their own licenses,
including markdown-it (MIT), @a2ui/web_core and @a2ui/lit (Apache-2.0), and lit (BSD-3-Clause).
