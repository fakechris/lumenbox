<!-- doc: reference-tools.zh
     title: 参考：内置工具
     family: manual
     status: current
     covers: reference-tools
     updated: generated
     generated: true
-->
# 参考：内置工具

[English](reference-tools.md) · 中文。本页由 `scripts/docs-reference.mjs` 生成，来源：`buildTools()`（src/host/tools.ts）、src/host/side-effects.ts 里的层级、src/host/tool-roster.ts 里的名单和 src/host/catalog.ts 里的目录工具组。
本页与来源不一致时 `npm test` 会失败；改来源，然后运行 `node scripts/docs-reference.mjs --write`。

73 个工具：`buildTools` 在所有可选项都打开时给出的清单——一台 box、视觉、主机执行器、桌面、飞书文档阅读器、模板暂存、一个搜索 key，以及连接器 github、feishu、dingtalk。真实的一轮拿到的更少；**何时提供**一栏写每个工具需要什么。工具说明来自源代码，保持英文。

- **层级**——一次调用对外界做了什么（side-effects.ts）：`observe` 只看，`self` 留在 box 里或只涉及提出请求的人，`reach` 越出 box 行事，`credential` 触及权限。
- **询问**——闸门是否先问人，以及确认卡片上的说法。由主机写，从不由智能体写。
- **名单**——`resident` 每一轮都带着；`deferred` 通过 `FindMcpTool` 找到、通过 `UseMcpTool` 调用。
- **工具组**——装上一个目录里的智能体时，它在哪些目录工具组（desk、web、code、team）里得到这个工具。

| 工具 | 做什么 | 层级 | 询问 | 何时提供 | 名单 | 工具组 | 参数 |
|---|---|---|---|---|---|---|---|
| `AskSecret` | Ask the person on one card for credentials (API key, token, password) and settings (a URL, an account), never seeing a secret's value. | self | 否 | 需要一台 box；分支里没有 | deferred | desk, web, code, team | `items`, `withdraw` |
| `AskUser` | Ask the person who gave you this work a question, when you genuinely cannot proceed without their answer — which of two things they meant, a value only they know, whether an assumption of yours is right. | self | 否 | 需要一台 box；分支里没有 | resident | desk, web, code, team | `question`, `options`, `recommended`, `default`, `expires_in_minutes` |
| `bash` | Sandbox bash (Debian, git, curl, python3, node, ffmpeg). | self | 否 | 需要一台 box | resident | desk, web, code, team | `check`, `command`, `network`, `why`, `secrets`, `secret_stdin`, `desktop`, `cwd`, `timeout_ms`, `background`, `service`, `on_end`, `wake_when` |
| `browser_act` | Act on the current page (one step, or a batch via `actions`) and get back the updated outline. | self | 否 | 需要一台 box | resident | web | `action`, `actions`, `why`, `ref`, `snapshot`, `find`, `expect`, `text`, `key`, `replace`, `commit`, `writePath` |
| `browser_fill_secret` | Type a vault secret into a field on the current page without ever seeing it. | credential | 是: “type a stored secret into a web page” | 需要一台 box | deferred | — | `ref`, `secret`, `part`, `snapshot` |
| `browser_open` | Open a URL in your box's browser and get the page back as an outline. | self | 否 | 需要一台 box | resident | web | `url`, `page` |
| `browser_pages` | Your tabs on this desktop, labelled p1, p2, …, with the one you are on marked. | self, list: observe | 否; list: 否 | 需要一台 box | deferred | — | `action`, `page` |
| `browser_read` | Read the current page's prose, without the outline. | observe | 否 | 需要一台 box | resident | web | — |
| `browser_scroll` | Scroll the page and get the outline afterwards. | self | 否 | 需要一台 box | deferred | web | `direction`, `amount` |
| `browser_snapshot` | Re-read the current page as an outline. | observe | 否 | 需要一台 box | resident | web | — |
| `browser_upload` | Attach a file from your box to a file input on the page, without touching the operating system's file chooser. | reach | 是: “upload a file from the box to a web page” | 需要一台 box | deferred | — | `ref`, `path` |
| `browser_verify_write` | After a commit step whose result you are not sure of, or before pressing one again: read the page (browser_snapshot) and record whether the step took effect — done, not_done or unknown. | observe | 否 | 需要一台 box | deferred | — | `mark`, `verdict`, `evidence` |
| `browser_wait_for` | Wait until the page says something, then get the outline. | observe | 否 | 需要一台 box | deferred | web | `for`, `value`, `seconds` |
| `Checkpoint` | Write down a result the moment you have it, so it survives if this turn stops before you reply — out of rounds, stopped by a person, a crash. | self | 否 | 总是 | resident | — | `name`, `value`, `partial` |
| `ClaimWork` | Take a piece of work so a teammate does not take the same one, or hand it back when you are done with it. | self | 否 | 总是；分支里没有 | deferred | desk, web, code, team | `work`, `release` |
| `Comments` | Comments people left on your delivered files and cards, each pointing at one place. | self | 否 | 总是；分支里没有 | deferred | desk, web, code, team | `action`, `id`, `text` |
| `computer` | Interact with the Linux desktop in your box: move and click the mouse, type, press keys, scroll, drag, and capture the screen. | self | 否 | 需要一台 box、视觉、桌面；分支里没有 | resident | — | `expect`, `actions` |
| `connector_request` | Call a connected service's API as the person who authorized it: github, feishu, dingtalk. | observe, or reach by call | 否; 按调用 是: “change something in the service as the person who connected it” | 需要任一连接器 | resident | — | `connector`, `method`, `path`, `body`, `headers` |
| `CorrectOrgKnowledge` | Correct an item of the organisation's knowledge, cited by its id (org:…). | self | 否 | 总是；分支里没有 | deferred | — | `action`, `id`, `reason`, `text`, `evidence` |
| `CreateAgent` | Create a new agent — a new teammate — with a name and a persona. | credential | 是: “create a new agent with its own tools” | 总是；分支里没有 | deferred | team | `from`, `name`, `description`, `title`, `tags` |
| `Delegate` | Hand a self-contained piece of work to a specialist engine installed in your box — deep work on a repository, where reading dozens of files and iterating against tests is the job itself. | self | 否 | 需要一台 box；分支里没有 | resident | code | `preset`, `prompt`, `cwd`, `tools`, `session`, `install`, `mode`, `session_id`, `steer`, `cancel`, `close` |
| `DeliverFile` | Mark a file in your box as what a task produced — its deliverable. | self | 否 | 总是；分支里没有 | resident | desk, web, code, team | `path`, `note`, `task_id` |
| `DingTalkWrite` | Put work into DingTalk (钉钉) through the connected app. | reach | 是: “change a resource in DingTalk” | 需要连接器 dingtalk | resident | — | `action`, `name`, `workspace_id`, `operator_union_id`, `summary`, `description`, `start`, `end`, `timezone`, `attendees` |
| `edit_file` | Change part of a file by replacing an exact piece of its text. | self | 否 | 需要一台 box | resident | desk, web, code, team | `path`, `old`, `new` |
| `FeishuWrite` | Put work into Feishu (飞书) through the connected app. | reach, bitable_search: self | 是: “change a resource in Feishu”; bitable_search: 否 | 需要连接器 feishu | resident | — | `action`, `title`, `markdown`, `document_id`, `folder_token`, `share_with`, `app_token`, `table_id`, `record_id`, `fields`, `contains`, `summary`, `description`, `start`, `end`, `due`, `timezone`, `attendees`, `assignees`, `task_guid` |
| `Forget` | Forget something the person asked you to forget — everywhere it was kept, not just in memory. | self | 否 | 需要一台 box、视觉、桌面；分支里没有 | deferred | — | `action`, `about`, `plan` |
| `Fork` | Run parallel clean-context forks, or guide/stop them. | self | 否 | 需要一台 box；分支里没有 | resident | desk, web, code, team | `action`, `briefs`, `background`, `mode`, `cwd`, `isolation`, `fork_id`, `message`, `reason` |
| `Goal` | The goal the person set for this conversation with /goal (docs/74): an objective you keep working toward until a gate you do not own says it is met. | self | 否 | 总是；分支里没有 | resident | — | `action`, `decisions`, `unchecked`, `evidence`, `items` |
| `HandBack` | A person's message in your task's thread was handed to you to decide (it says so at the top). | self | 否 | 总是；分支里没有 | deferred | — | `task_id`, `reason` |
| `HandOverDesktop` | Hand your desktop to the person for something only they can do there — a login, a captcha, a payment — with one instruction they will read on the card. | self | 否 | 需要一台 box；分支里没有 | deferred | desk, web, code, team | `instruction`, `reason` |
| `Jobs` | The background commands you started with `bash` (background: true, or one that ran on past its window). | self, list: observe | 否; list: 否 | 需要一台 box | deferred | desk, web, code, team | `action`, `job_id`, `until`, `timeout_ms` |
| `list_dir` | List a directory in your box, with entry types and sizes. | observe | 否 | 需要一台 box | resident | desk, web, code, team | `path` |
| `local_copy` | Copy a file or folder between this computer and your sandbox. | self | 否 | 需要a folder connected on this computer；分支里没有 | resident | — | `direction`, `local`, `sandbox` |
| `local_files` | Read the folders the person connected for you on this computer (本机), their own Mac outside your sandbox: - /srv/folder (can change) list: a folder's entries. | self, list: observe, read: observe | 否; list: 否; read: 否 | 需要a folder connected on this computer；分支里没有 | resident | — | `action`, `path`, `start_line`, `end_line`, `why` |
| `local_run` | Run a command on this computer in a connected folder, through the person's shell. | credential | 是: “run a command on this computer” | 需要a folder connected on this computer；分支里没有 | resident | — | `command`, `in`, `why`, `secrets` |
| `NoteSiteLearning` | Keep something you found out about a site, for whoever in this box opens it next — you or a teammate. | self | 否 | 需要一台 box | deferred | — | `url`, `text`, `worked` |
| `NothingToSay` | End this turn on purpose with nothing delivered: the message was not for you, the routine does not apply, the fork's result changes nothing you need to say. | observe | 否 | 总是；分支里没有 | resident | — | `reason` |
| `Orchestrate` | Run the same question over many items — one sub-agent per item, each with fresh context — and, if you give a `reduce` brief, one more that combines their answers. | self | 否 | 需要一台 box；分支里没有 | deferred | — | `brief`, `items`, `prompt`, `expect`, `reduce` |
| `OrgSkills` | Inspect, install, update, and undo organisation shared skills in this sandbox's writable skills directory. | self, list: observe, inspect: observe | 否; list: 否; inspect: 否 | 总是；分支里没有 | deferred | — | `action`, `slug`, `expectedLocalDigest`, `expectedOrgVersion`, `removeFiles`, `summary`, `revisionId` |
| `OtherThreads` | List the other conversations in this same chat, and read one. | observe | 否 | 总是；分支里没有 | deferred | desk, web, code, team | `read`, `search` |
| `Outbox` | Put an outward step in the person's Outbox instead of taking it: a message to someone other than the person you are talking to, a post, a submission, an email. | self | 否 | 总是；分支里没有 | deferred | — | `kind`, `target`, `body`, `why`, `background` |
| `PackTemplate` | Stage a bot template or preview one skill for organisation review. | self | 否 | 需要模板暂存；分支里没有 | deferred | — | `skill_draft`, `description`, `name`, `title`, `memory`, `skills`, `routines`, `connectors`, `getting_started` |
| `PoppyConverse` | Send a message to a Poppy company's own agent and get its reply. | reach | 是: “send a message to a company's agent” | 总是 | deferred | — | `domain`, `message`, `conversation_id` |
| `PoppyDiscover` | Check whether a company supports the Personal Agent Protocol (Poppy), before acting for the user at its website or API. | observe | 否 | 总是 | deferred | — | `domain` |
| `PoppyRequest` | Send one HTTPS request to a Poppy company with this agent's signed Session — only to its destinations: pages on exactly its domain, and endpoints its poppy.json or UCP profile lists (PoppyDiscover shows them); anything… | observe, or reach by call | 否; 按调用 是: “send a signed request that changes something at a company” | 总是 | deferred | — | `method`, `url`, `body`, `headers`, `domain` |
| `PoppyStatus` | This agent's Poppy state here: its identity, the companies it has Sessions with, and sign-ins (none yet). | observe | 否 | 总是 | deferred | — | — |
| `Promote` | Propose that something you already have become part of the organisation's knowledge — what every member's agents (scope 'org') or this box's (scope 'box') may rely on. | self | 否 | 总是；分支里没有 | deferred | — | `memory`, `task_id`, `statement`, `scope`, `evidence` |
| `read_file` | Read a file from your box. | observe | 否 | 需要一台 box | resident | desk, web, code, team | `path`, `start_line`, `end_line`, `values` |
| `ReadFeishuDoc` | Read a Feishu/Lark document (feishu.cn/docx/… or /wiki/… link) as text, using the bot's own workspace identity. | observe | 否 | 需要飞书文档阅读器 | deferred | web | `url` |
| `ReadHistory` | Search or read the recorded history of a conversation — what was actually said, what was called, and what came back. | observe | 否 | 总是 | deferred | desk, web, code, team | `conversation`, `search`, `from`, `to`, `epoch`, `around`, `agent` |
| `ReadKept` | Read missing evidence from a recorded tool result by original call ID. | observe | 否 | 总是 | deferred | — | `call`, `from`, `to` |
| `Recall` | Search everything you have kept, including what the memory section did not show you. | observe | 否 | 总是 | deferred | desk, web, code, team | `search`, `shared` |
| `RememberFact` | Keep something across conversations. | self | 否 | 总是；分支里没有 | resident | desk, web, code, team | `fact`, `scope`, `replaces` |
| `Reminder` | Set a one-off reminder for yourself: when it is due you are woken with your note. | self | 否 | 总是；分支里没有 | deferred | — | `action`, `message`, `due`, `chat`, `id` |
| `ReportRoutineOutcome` | Declare the structured final outcome of this routine run before ending the turn: `done` (completed the routine's work), `noop` (checked and found nothing to act on), `blocked` (cannot finish without external input, perm… | self | 否 | 总是；分支里没有 | deferred | — | `outcome`, `alertIds`, `mainReport`, `needsHuman`, `question`, `separateInput`, `reason` |
| `RunOnHost` | Run a command on the person's own computer — the machine LumenBox runs on, outside your box. | credential | 是: “run a command on the person's own machine” | 需要主机执行器；分支里没有 | resident | — | `command`, `why`, `secrets` |
| `RunOperation` | Run a taught operation: a skill whose folder holds operation.json replays its browser (and desktop) steps with no model, and returns its output as JSON. | reach | 是: “replay a taught browser operation” | 需要一台 box | deferred | — | `skill`, `input` |
| `SearchHistory` | Search every recorded conversation of yours and your teammates' for exact words or a regex, newest first. | observe | 否 | 总是 | deferred | desk, web, code, team | `words`, `regex`, `since`, `agent`, `conversation`, `kinds` |
| `SendRoutineMessage` | Deliver through a host channel when the routine requests it. | reach | 是 | 例程未列 allowed-tools 时须声明 outbound，已列时须包含该工具；分支里没有 | resident | — | `action`, `channel`, `target`, `body`, `why` |
| `SendToAgent` | By default, the current work awaits the result. | self | 否 | 总是；分支里没有 | resident | desk, web, code, team | `expect_result`, `target_id`, `message`, `priority` |
| `SetPlan` | Write or replace your plan for the work you are doing. | self | 否 | 总是 | deferred | desk, web, code, team | `plan` |
| `SetTodos` | Publish your steps before multi-step work and keep them current. | self | 否 | 总是 | resident | desk, web, code, team | `next`, `todos` |
| `ShowUI` | Show the person a card you compose when prose would make them squint. | self | 否 | 需要一台 box；分支里没有 | resident | desk, web, code, team | `surface`, `components`, `data`, `patch`, `title`, `close` |
| `TaskProgress` | Read/report business-object progress for this admitted task. | self | 否 | 总是 | resident | — | `action`, `stage`, `unit`, `total`, `expectedRevision`, `sourceSequence`, `reportId`, `observedAt`, `counts`, `objects`, `checks`, `sourceId`, `cursor` |
| `Tasks` | The team's task ledger. | self | 否 | 总是；分支里没有 | resident | desk, web, code, team | `action`, `id`, `deliverable`, `due`, `goal_area`, `commitment`, `waiting_on`, `blocked_by`, `parent`, `brief`, `offline`, `sign_off`, `snooze_until`, `reason`, `title`, `description`, `temporary`, `status`, `note`, `level`, `discovery_kind`, `source`, `evidence`, `why_now`, `propose`, `outcome`, `scope`, `constraints`, `acceptance`, `verification`, `expected_version`, `options`, `assignee`, `reviewer`, `list_status` |
| `Teammates` | Who you can message: your teammates in this box, by name, from the host's own roster. | observe | 否 | 总是 | deferred | desk, web, code, team | — |
| `Tell` | Tell the person one thing now and keep working: a finding, a file, a changed plan. | self | 否 | 总是；分支里没有 | resident | — | `text`, `files`, `replaces`, `withdraw` |
| `UpdateAgent` | Edit another agent's name, description, role label, or teams. | credential | 是: “change an agent's tools or instructions” | 总是；分支里没有 | deferred | team | `agent_id`, `name`, `description`, `title`, `tags` |
| `Verify` | Verify a piece of work on your desktop and hand the person a report with a recording. | self | 否 | 总是 | deferred | — | `action`, `title`, `version`, `scenarios`, `assertion`, `result`, `observed`, `conclusion` |
| `WaitForControl` | Wait until a person who took over your desktop hands it back. | observe | 否 | 需要一台 box、桌面 | deferred | — | `seconds` |
| `WebFetch` | Read a web page as text. | observe | 否 | 总是 | resident | web | `url` |
| `WebSearch` | Search the web and get back titles, URLs and short descriptions. | observe | 否 | 需要搜索 key | resident | web | `query`, `count` |
| `write_file` | Write a text file in your box, creating parent directories as needed and overwriting any existing file at that path. | self | 否 | 需要一台 box | resident | desk, web, code, team | `path`, `overwrite`, `content` |
