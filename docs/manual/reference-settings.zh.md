<!-- doc: reference-settings.zh
     title: 参考：设置面板
     family: manual
     status: current
     covers: reference-settings
     updated: generated
     generated: true
-->
# 参考：设置面板

[English](reference-settings.md) · 中文。本页由 `scripts/docs-reference.mjs` 生成，来源：`SETTINGS_PANES`（src/web/settings-registry.ts），设置对话框按它渲染标签页。
本页与来源不一致时 `npm test` 会失败；改来源，然后运行 `node scripts/docs-reference.mjs --write`。

16 个面板。**配置**是面板在 `~/.agentbox/config.json` 里改的项；**API** 是它背后的路由。由脚本挂载的面板，在那个脚本加载后才出现。

| key | 面板 | 用途 | 配置 | API | 挂载 |
|---|---|---|---|---|---|
| `model` | 模型 | 模型 provider、模型和它的 key、联网搜索 key、额度用完时的备用 provider、决策模型，以及内置的提示词。 | `provider`, `model`, `baseUrl`, `fallbackProviders`, `env` | `/api/config`, `/api/config/test`, `/api/config/models/minimax`, `/api/prompt-parts`, `/api/provider/fallbacks`, `/api/provider/rests`, `/api/jev` | 页面自带 |
| `boxes` | 沙盒 | 安装级设置和沙盒页入口。管理机器和更新镜像请打开沙盒页。组织版还显示配额和通讯录同步。 | `boxImage`, `boxCpus`, `boxes`, `personalBoxQuota`, `personBoxQuotas`, `departmentBoxQuotas`, `hostExec`, `startupItem`, `upgradeHour` | `/api/box/up`, `/api/boxes`, `/api/quotas`, `/api/directories`, `/api/box/image`, `/api/diagnostics/resources`, `/api/nodes`, `/api/browser-sites`, `/api/browser-sessions` | 页面自带 |
| `doors` | 渠道 | 通往这个安装的渠道、接入的连接器，以及在等着被放进来的人。 | `channelAllow` | `/api/channels`, `/api/connectors` | 页面自带 |
| `team` | 团队 | 权限范围、密钥、人员与邀请、/api/v1 的服务令牌、MCP 服务器，以及团队的各项上限：暂停的 agent、推送额度、花费上限、反复失败的定时任务、共享记忆审核。 | `mcpServers`, `teamMemoryReview` | `/api/scopes`, `/api/vault`, `/api/principals`, `/api/mcp`, `/api/extensions/reload`, `/api/agents/pauses`, `/api/agents/push-budget`, `/api/agents/spend-limits`, `/api/schedules/runs`, `/api/memory/team-review`, `/api/client-tokens` | 页面自带 |
| `audit` | 审计 | 给管理员：一条跨审计账本的时间线——谁在何时、从哪里对谁做了什么（包括一次批量处置涉及的每一项工作），可按人、沙盒、操作类型和时间筛选；以及把整个安装在一段时间内的审计记录导出成一个可离线校验的包。 | — | `/api/audit`, `/api/audit/export` | 只在新页面 |
| `mine` | 我的 | 属于你的东西：你的手机、你的 /api/v1 个人令牌、你的 MCP token、你的长期批准、闸门本会问你的事，以及 agent 对你的了解。 | — | `/api/devices`, `/api/devices/pairing`, `/api/devices/remove`, `/api/mcp/tokens`, `/api/policy`, `/api/person`, `/api/client-tokens` | 页面自带 |
| `memory` | 记忆 | 每个 agent 记住了什么、每条记忆从哪里来，以及修改或删除它；提议写入组织知识的内容，批准它，以及为已有条目改错。 | — | `/api/memory`, `/api/org-knowledge`, `/api/memory/org/items` | 页面自带 |
| `supervision` | 监督 | 看门狗：工作停滞时提醒你；监督者：你给它一个目标，它一直盯到结束；以及模型评判的校准：每个评判和人的判断有多一致，并给它最近的判决做标注。 | — | `/api/supervision`, `/api/calibration` | 由脚本挂载 |
| `machine` | 本机 | 智能体能不能使用本机，以及给每个智能体连接的文件夹——只能在本机的 LumenBox 应用里连接、允许修改和断开，允许修改之前只读；从别的设备上能看到本机在不在线。在应用里还有这台机器的用途：个人的机器或个人 + 组织，靠加入或断开组织切换。 | — | `/api/this-computer` | 由脚本挂载 |
| `guests` | 访客 | 只在组织里有：agent 在群里给访客的每一条回答，可按群、agent、时间查看，附审查结论——替组织许诺或说了知识里没有的内容会标红；等管理员批准的回答；以及哪些群先审后发。谁回答访客和知识集在「团队」里设置。 | — | `/api/guests`, `/api/guests/audit` | 由脚本挂载 |
| `organisation` | 本组织 | 只在组织里、给管理员：成员登录用的渠道应用、公开地址、激活成员，各带状态。其余设置在「渠道」和「团队」里。 | — | `/api/channels`, `/api/channels/public-url`, `/api/activations` | 只在新页面 |
| `organisations` | 组织 | 这个 app 在单机部署之外连接的组织：用地址或邀请链接加入、打开、断开。每个组织也是窗口最左一栏里的一项，显示你在那里的角色和它自己的计数；打开后在这个窗口里显示组织自己的页面。只在桌面 app 里有；每个组织的令牌存在系统钥匙串里。 | — | — | 由脚本挂载 |
| `skills` | 技能 | 沙盒中可用的技能、连接授权与环境就绪状态，以及组织下发和共享的技能。 | — | `/api/org-skills` | 只在新页面 |
| `vault` | 密码与密钥保险箱 | 安全保存网站登录凭据与接口密钥，供智能体在授权范围内使用且不在对话中暴露明文。 | — | `/api/vault` | 只在新页面 |
| `topology` | 成员、沙盒与机器拓扑 | 组织内的成员、个人与团队沙盒及计算机器映射：普通成员查看协作地图与自身沙盒状态，管理员管理资源与交接。 | — | `/api/boxes` | 只在新页面 |
| `system` | 系统 | 运行状态与组件版本、用量与运行状况报表入口、未处理异常、外部事件接入账本，以及全局运行与内部记录归档治理。 | — | `/api/state`, `/api/exceptions`, `/api/event-ledger`, `/api/usage-report`, `/api/health-report`, `/api/work-management`, `/api/tasks/archive` | 只在新页面 |
