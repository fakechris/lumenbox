<!-- doc: glossary
     title: Glossary and controlled vocabulary
     family: spec
     status: current
     domain: vocabulary
     updated: 2026-11-30
-->
# Glossary and controlled vocabulary

One concept, one word. This page names every first-class concept a person meets in
LumenBox: the word a person reads (English and Chinese), the word the code and the specs use,
how one is identified, the words for its states, and where a person reaches it. A spec may
use the internal word; a page written for a person (README, docs/37, docs/38, and every
`audience: user` page) uses the user-facing word, and `npm test` refuses the deprecated
synonyms listed below (`scripts/docs-lint.mjs`, `lintVocabulary`). Code identifiers are not
renamed: `door`, `worker`, `expert`, `front` stay in the code and the specs.

## Five decisions

1. **Channel, not door.** A person reads *channel* (渠道): Settings → Channels, "Add channel".
   The specs and the code keep *door* (docs/22 §1 already writes "Channel (door)"), because
   "a door grants nothing" is how the authority model is argued. Why channel: it is the word
   the API (`/api/channels`), the source tree (`src/channels/`) and the user guides already
   used, and it is the word other agent products use for an IM connection. A conversation in
   an IM app is a **group chat** (群), never a channel and never a room.
2. **Agent is the only word for an agent; in Chinese it is 智能体** (docs/112, 2026-11-29). Not
   bot, buddy, worker, expert or specialist, and in Chinese not 机器人 or 成员. 成员 is a person in an
   organisation and nothing else. *Bot* survives only inside a product name (Grok Bot) and as the
   IM platform's own object in a sentence about that platform's console.
3. **Team, team template and front are three different things.**
   - A **team** is a label a person or an agent puts on agents in one box, so they are listed
     together; an agent may be on up to five teams (docs/45).
   - A **team template** is a template that makes several agents in one step; once made, they
     are an ordinary team named after the template (docs/94). The code keeps *crew*
     (`CATALOG_CREWS`); a person never reads it (INV-2370).
   - **Front** and **workers** are internal roles (docs/42): the agent a person talks to keeps
     its turns short and hands heavy work to background runs. A person sees *the default
     agent* (who answers a message that names nobody) and *background runs*; the words
     front agent and worker are not user-facing.
4. **Owner, Admin and account holder are three layers, one word each** (INV-1685, docs/95).
   Each word names one layer, and no layer borrows another's word.
   - The **Owner** (机主) is the one person of a single-machine installation: the desktop app on one
     computer. The app's first start creates them; nobody signs in to become the Owner. A
     single-machine installation never adds a second person (docs/95 §2).
   - An **Admin** (管理员) runs an organisation installation: a server, whose first Admin redeems
     the bootstrap code. A single-machine installation never becomes an organisation; to work with
     others, its Owner joins or creates one. An installation shows an Owner or Admins, never
     both.
   - An **account holder** (账户持有人) manages a tenant on the control plane (docs/08). The code
     value stays `owner` (`src/control`); only the words a person reads say account holder.
5. **Installation and machine are two axes** (docs/96). An *installation* is who decides
   (single-machine or organisation). A *machine* is where a box runs: this computer, a VM, the
   organisation's cluster, or an organisation node. A person reads *machine* (机器), never
   *box host* or 宿主. The first run asks a machine's use, with three answers: **personal
   machine** (个人的机器), **personal + organisation** (个人 + 组织), **organisation node**
   (组织的节点). A machine's own environment, used as a box, is its **native environment**
   (原生环境).

6. **Sandbox is the word for a box** (docs/112, 2026-11-29). A person reads *sandbox* (沙盒): *your
   sandbox* (你的沙盒) is the one that is theirs, on the desktop and in an organisation alike; a
   *team sandbox* (团队沙盒) is one several people use. The code, the specs and the CLI keep *box*.
   Not computer (电脑), cloud host (云主机), Box, 盒子 or 机器 for a sandbox: 电脑 collides with this
   computer, and 本机 is reserved for the native environment.

7. **Name the subject of each statement.** Use one term for each concept in both
   languages. Keep internal field names in API references. In particular, do not
   use *personal* on its own to describe an installation, a sandbox or access.
   - **Installation mode** (部署模式) comes from `installation.mode`. Use
     *single-machine installation* (单机部署) or *organisation installation* (组织部署).
   - **Staff** (成员) are people on the organisation’s roster. Use *staff member*
     for one person. Admin is a role. A guest and an agent are outside this term.
     Use *personal* for a person’s own items, such as a personal token.
   - **Sandbox assignment** (沙盒归属) identifies whose sandbox it is. In an
     organisation, `personal: true` on a sandbox means the organisation assigned
     it to a staff member. Use *staff sandbox* (成员沙盒) for the category.
     Say *your sandbox* (你的沙盒) or *Ada’s sandbox* (Ada 的沙盒).
   - **Sandbox members** (沙盒成员) are the people who can open its conversations.
     Check the current membership. Neither the assignment nor an agent's
     `visibility` field establishes the audience of a report.
   - **Main conversation** (主对话) identifies the destination on one agent.
     *Delivered* (已送达) means the report reached that destination. It gives
     no evidence that the recipient read it.

   Example: “The organisation assigned this sandbox to Ada. Ada is its only
   member.” / “组织把这个沙盒分配给了 Ada。目前只有 Ada 能以成员身份进入。”

## Concepts

| User-facing name (en / zh) | Internal name (code, specs) | Identifier | State words | Entry points (app · IM · CLI) |
|---|---|---|---|---|
| **sandbox** / 沙盒 | box (Box); "room" in docs/22 §1 | box name, e.g. `default`; Docker container `agentbox-box` | preparing · ready · stopped · failed (docs/112 §3) | the sidebar's sandbox headings, Settings → Sandboxes · — · `agentbox box up/attach/list/down/status` |
| **agent** / 智能体 | Agent, AgentProfile; "worker" in docs/22 | agent id (lowercase name), e.g. `ada` | idle · working · paused | sidebar `+`, Configure, Settings → Team · `@name` · `agentbox agent new` |
| **team** / 团队 | agent `tags` | lowercase name with hyphens, at most 24 characters | — (a label: on or off an agent) | Configure → Teams field · — · `CreateAgent`/`UpdateAgent` `tags` |
| **team template** / 团队模板 | `CATALOG_CREWS` (catalog.ts) | crew slug, e.g. `media-desk` | on offer · made | New agent → From a template · — · `GET /api/templates/shelf` |
| **catalog** / 目录 | catalog.ts: experts, crews, connectors | entry slug | in the catalog · added | New agent → catalog chips · — · `GET /api/catalog` |
| **template** / 模板 | AgentTemplate, `.lumenbox-template.json` or a directory with `template.json`; one agent per template | template slug | staged · imported · stamped | New agent → From a template, Import a template file · — · `agentbox template import/share/download` |
| **channel** / 渠道 | door, Channel record (docs/22, docs/53) | channel id, the prefix of every identity it mints, e.g. `feishu-work:ou_…` | connected · not connected · needs a restart | Settings → Channels · the chat itself · — |
| **group chat** / 群 | chat, "room" in channel code | platform chat id, e.g. `oc_…` | group rule `addressed` · `all` | Settings → Channels group rule · the group · — |
| **installation** / 安装 | Installation: the roster's `installation.mode` (docs/22 §1a), its kinds in docs/95 | single-machine: this computer; organisation: its name and address | single-machine (单机部署) · organisation (组织部署) | the sidebar's first level (INV-1691) · — · `agentbox web --desktop` (single-machine, the app passes it), `agentbox web` on a server (organisation) |
| **machine** / 机器 | box host: where a box runs — `BoxEntry.kind` `docker`, `attached` or `host`, or a pod of a server's `AGENTBOX_BOX_BACKEND=kubernetes` (docs/96 §2) | none in today's code: `GET /api/boxes` gives each box's `kind` and, for a VM or a native environment, its endpoint address; the box name names a box, not a machine; a node's id arrives with INV-1697 | this computer (本机) · a VM · the organisation's cluster · an organisation node | Settings → Sandboxes · — · `agentbox box up`, `box attach`, `host up`, `box connect` |
| **machine use** / 这台机器的用途 | the first-run choice (docs/96 §3, INV-1696) | one per machine, in this machine's configuration | personal machine (个人的机器) · personal + organisation (个人 + 组织) · organisation node (组织的节点) | the first-run wizard, Settings → This machine (本机) · — · — |
| **organisation node** / 组织的节点 | a machine the organisation owns, running LumenBox with no single-machine installation; its boxes are the organisation's (docs/96 §4, INV-1697) | the node credential the organisation issued | online · offline · revoked | the organisation's Settings → Sandboxes · — · the first run's "organisation node" |
| **native environment** / 原生环境 | box kind `host`: the box daemon headless on the machine itself (INV-438, `src/boxd/headless.ts`) | box name, e.g. `studio-mac` | running · stopped · unavailable | Settings → Sandboxes; on a personal machine the app runs this computer's, Settings → 本机 (INV-2393) · — · `agentbox host up <name>` |
| **this computer** / 本机 | the Mac the desktop app runs on, and its native environment the app runs (docs/96 §9); seen from another device it is called by the Mac's own name, never 电脑 | the Mac's system name, e.g. "Chris的MacBook Pro" | online · not online (last online …) · off | Settings → 本机 · — · — |
| **connected folder** / 连接的文件夹 | a grant in `this-computer.json` (`LocalGrant`, src/host/this-computer.ts): one folder for one agent, chosen in the system folder picker | the folder's name, e.g. 项目A | read-only (只读) · can change (可修改) · offline (不在线) · runs commands without asking (运行命令不再询问) | the chips above the agent's conversation and + beside the message box, Settings → 本机 · the folder's card is answered in a chat, never connected there · — |
| **always allow** / 一直允许 | a standing grant of the policy gate (`StandingGrant`, src/host/policy.ts): one exact action, or for a command on this computer a prefix (`LocalRule` `prefix`, src/host/command-prefix.ts) or a whole folder (`folder`) | — | exact (这条命令) · prefix (以…开头的命令) · without asking (运行命令不再询问) | the card's *Always allow…*, the folder's chip, Settings → Mine → Standing approvals · 一直允许 · — |
| **command on this computer** / 本机命令 | `local_run` (src/host/local-tools.ts), formerly `RunOnHost`: a command in a connected folder, run by this computer's native environment under its isolation | — | asked · allowed · ran · refused | the conversation's card and steps · the card's buttons · — |
| **person** / 人 | Principal, Identity | principal id; identity `<channel id>:<subject>` | viewer · driver · admin | Settings → Team → People · `bind CODE` · — |
| **Owner** / 机主 | Principal with role `admin` on an installation whose `installation.mode` is `single-machine` (installation.ts, docs/22 §1a) | principal id `local:owner`; the ids a merge folded in are its aliases (INV-1698) | Owner (the only person; never converted) | Settings → Team → People (Owner · 机主; *See whether these are all me* on an older desktop roster) · `bind CODE` with the Owner's own code · `agentbox web --desktop` (the app passes it) |
| **Admin** / 管理员 | Principal with role `admin` on an organisation installation (`installation.mode` absent or `organisation`) | principal id | admin | Settings → Team → People · the bootstrap code's sign-in page · — |
| **guest** / 访客 | a sender on no roster; in an organisation an agent set to answer guests runs a guest turn for them (`runGuestTurn`, docs/97) | the sender's identity `<channel id>:<subject>` | answered · refused · over today's limit | Settings → Team → Guests and Settings → Guests (organisation only) · the group chat · — |
| **public to guests** / 对访客公开 | the organisation's guest knowledge, in knowledge collections (`GuestDesk`, `guests.jsonl`, docs/97 §4 and §7 note) | entry id | — (on the list or not) | Settings → Team → Guests · — · `POST /api/guests/knowledge` |
| **knowledge collection** / 知识集 | a named set of entries public to guests; the default is 组织通用 (`general`); each agent ticks the ones its guest turns may read (`GuestDesk.viewFor`, docs/97 §7 note, INV-1713) | collection id, `general` for 组织通用 | ticked · not ticked (per agent) | Settings → Team → Guests · — · `POST /api/guests/collections`, `POST /api/guests/ticks` |
| **account holder** / 账户持有人 | control-plane membership role `owner` (src/control/store.ts) | user id in the tenant | account holder · member · viewer | the control plane's admin surface · — · `scripts/control-admin.sh` |
| **task** / 任务 | Task, the board | `tN`, e.g. `t12` | open · doing · blocked · review · done · dropped | Tasks tab · `/continue tN`, `/recover tN`, 停, 可以 · MCP `task_status` |
| **goal** / 目标 | pursuit (goal-mode.ts); not `Task.goal`, which is a reminder of a person's aim (docs/74) | the task it lives on, `tN` | active · verifying · paused · complete · cleared | Settings → Supervision · `/goal <text>` · MCP `goal_start` |
| **routine** / 例行任务 | routine: a skill with `schedule:` or `trigger:` (docs/44) | skill slug | off · observe · auto | Automations tab · reports to a group chat · `agentbox routines runs <slug>` |
| **skill** / skill | Skill, `SKILL.md` | folder slug under `/home/box/work/skills/` | — (present or absent in a box) | `/` in the chat input lists them · — · `agentbox skills import/improve` |
| **engine** / 引擎 | preset, `Delegate`, ACP session (docs/81, docs/84) | preset name, e.g. `claude`, `codex`, `self` | running · finished · failed | background run on a task · — · `Delegate` tool |
| **background run** / 后台运行 | worker, `Delegate` preset `self` (docs/42) | the job id on the task | running · finished · failed | the task stays `doing` on the Tasks tab · — · — |
| **extension** / 扩展 | extension module (docs/34) | file name in `~/.agentbox/extensions/` | loaded · failed | Settings → Team → Reload extensions · — · `agentbox extensions reload` |
| **memory** / 记忆 | MemoryRecord; own tier and team tier (docs/24) | record id | live · held · waiting for approval · approved · rejected | Settings → Memory · — · `RememberFact`/`Recall`/`Forget` |
| **organisation knowledge** / 组织知识 | an L1 item: a memory record with `scope: "org"`, an owner and a verified state, written only by promotion (docs/98 §3–§5) | item id (none in today's code) | waiting for approval · verified · unverified · stale · superseded · retracted | none in today's code: Settings → Memory and a `Promote` tool, to be built (docs/98 §11) |
| **record** / 记录 | ledgers, transcripts, audit (docs/05) | ledger file and line | — (append-only) | Audit tab · — · `agentbox usage`, `agentbox audit export` |
| **approval** / 确认 | policy gate, consent, side-effect tier (docs/22 §5) | the request id on the card | waiting · allowed once · always allowed · refused | approval card in the chat, task detail → Gate (each step's verdict and why) · reply 允许 / 一直允许 / 拒绝 · `~/.agentbox/rules` |
| **tool permission** / 工具权限 | ToolPermissions (tool-permissions.ts) | tool name or tool group | allowed · ask me · off | Configure → tool chips · — · agent profile `toolPermissions` |
| **configuration version** / 配置版本 | ConfigVersion (agents/config-versions.ts, INV-1669) | `vN` per agent, numbered from 1 | in effect · saved, applies from the next turn | Configure → History, the `config vN` chip beside Configure, task detail → Configuration · — · agent `config-versions.jsonl` |
| **connector** / 连接器 | connector, OAuth credential, MCP server (docs/53) | provider id, e.g. `notion` | connected · not connected | Settings → Channels → Connectors · — · config `mcpServers` |
| **MCP endpoint** / MCP 入口 | MCP face, side door (docs/33) | the endpoint `/mcp` and its token | token valid · revoked | — · — · `agentbox mcp` |
| **personal token** / 个人令牌 | client token, kind `personal` (docs/106 §4.3, client-token-routes.ts) | token id; the value starts `lbxp_` and is shown once | valid · expired · revoked | Settings → Mine → Personal tokens for your scripts · — · — |
| **service token** / 服务令牌 | client token, kind `service`, with a view (docs/106 §4.3) | token id; the value starts `lbxs_` and is shown once | valid · expired · revoked | Settings → Team → Service tokens (Admin) · — · — |
| **watchdog** / 看门狗 | watchdog (docs/91) | — (one per installation) | on · off | Settings → Supervision · alerts in a chat · `agentbox watchdog` |
| **supervisor** / 监督者 | outside supervisor (docs/90) | the goal it watches | idle · watching · stopped | Settings → Supervision · — · `agentbox supervise`, `agentbox supervision` |
| **deliverable** / 交付物 | `DeliverFile`, task deliverables (INV-1663) | file digest on the task | delivered · refused (broken file) | task detail → Deliverables · the file in the chat · `DeliverFile` tool, MCP `fetch_deliverable` |
| **bundle** / bundle | Bundle (docs/22 §8) | bundle name | — (attached to a box or not) | — · — · `agentbox bundle migrate` |

## Deprecated synonyms

`npm test` refuses these words in user-facing pages. Text inside backticks, code blocks,
link targets, HTML attributes and URLs is not checked, so a command or a file name may keep
its spelling.

| Deprecated synonym | Use instead | Note |
|---|---|---|
| `door`, `doors` | channel | The specs keep *door*. |
| `bot`, `bots` | agent | Except inside an allowed name below. |
| `buddy`, `buddies` | agent | |
| `worker`, `workers` | agent, or background run | docs/42's sense is a background run. |
| `expert`, `experts`, `specialist`, `specialists` | agent | A catalog entry for one agent is an agent. |
| `front agent` | the default agent | |
| `room`, `rooms` | sandbox, or group chat | docs/22 used *room* for a box. |
| `team room` | team chat | |
| `机器人` | 智能体 | docs/112: 智能体 is the Chinese word for an agent. |
| `箱子`, `工作机` | 沙盒 | docs/112: a person reads 沙盒 for a box. |
| `一道门`, `这道门` | 渠道 | |
| `box host`, `box hosts` | machine | The specs keep *box host* (docs/96). |
| `host box`, `host boxes` | native environment | The code keeps `kind: "host"`. |
| `宿主` | 机器 | Covers 宿主机. |
| `box`, `boxes`, `shared box`, `personal box` | sandbox, your sandbox, team sandbox | docs/112. Code, specs and the CLI keep *box*: write a command in backticks (`agentbox box up`). Case is not checked, so *Box* is refused too. |
| `盒子`, `电脑`, `个人 Box`, `共享 box` | 沙盒, 你的沙盒, 团队沙盒；this computer itself is 本机 | docs/112. 电脑 collided with this computer; 机器 stays for where a sandbox runs (decision 5). |
| `agent`, `agents` | 智能体 | In Chinese copy only: English keeps *agent* (docs/112). |
| `crew`, `crews` | team template | INV-2370: one word for what agents are made from. The code keeps *crew*. |
| `小队` | 团队模板 | INV-2370. |
| `ready-made` | template | INV-2370: where a template comes from is not another name for it. |

## Not checked by `npm test` (docs/112)

Two old uses cannot be told from right ones by a word list, so a writer and a reviewer check them:

| Old use | New word | Note |
|---|---|---|
| `成员` meaning an agent | 智能体 | 成员 is only a person in an organisation. |
| *computer* meaning a sandbox | sandbox | *This computer* is right where it means the computer itself (本机). |

## Allowed names

A proper name keeps its spelling even when it contains a deprecated word.

| Name | Why |
|---|---|
| `Grok Bot` | A product name. |

## Writing rules

1. One sentence says one thing.
2. Use the active voice: say who does it. "The agent opens the file", not "the file is opened".
3. One concept, one word: the user-facing word in the table above, every time.
4. Write the step before the reason: the thing to press, then why.
5. Name the place: "Settings → Channels", not "the settings".
6. A boundary is one sentence in a fixed form: "X is not Y: … check it at …". Example: "Run
   complete is not work accepted: a person decides Done on the Tasks tab."
7. Use a number, not "several" or "a few".
8. Do not use a word the reader has not met on the page or in this glossary.
9. Keep commands, paths and identifiers in backticks, exactly as typed.
10. Prefer short words; a sentence of more than 25 words is two sentences.
