/**
 * The Settings dialog's panes (INV-1660): one entry each — the key every field carries as
 * `data-settab`, the title on its tab, what it is for, and what it reads and writes (the
 * config.json keys and the API routes behind it).
 *
 * The tabs used to be literal anchors in settings-dialog-html.ts, and a script-mounted pane
 * (Supervision) wrote its own; a pane's name was whatever each place last typed. Now the dialog
 * renders its tab row from this list, a pane mounted by a script takes its title from here,
 * `docs/manual/reference-settings.md` is generated from it, and architecture-guard fails a
 * `data-settab` key that is not listed or a tab anchor written anywhere else.
 */

export interface SettingsPane {
  key: string;
  title: string;
  /** The title in Chinese: the page reads it in the person's language (INV-1684). */
  titleZh: string;
  /** One sentence: what a person comes to this pane for. */
  about: string;
  aboutZh: string;
  /** The `~/.agentbox/config.json` keys this pane edits; empty when it edits other stores. */
  config: readonly string[];
  /** The API routes the pane reads and writes. */
  apis: readonly string[];
  /** `page`: the tab is in the dialog's markup. `script`: a script mounts it when it loads. `rebuilt`: only the rebuilt page has it (next-settings-ui.ts), the classic dialog has no tab. */
  mounted: "page" | "script" | "rebuilt";
}

export const SETTINGS_PANES: readonly SettingsPane[] = [
  {
    key: "model",
    title: "Model",
    titleZh: "模型",
    about: "The model provider, its model and key, the web search key, fallbacks when the plan runs out, the decision model and the built-in prompt parts.",
    aboutZh: "模型 provider、模型和它的 key、联网搜索 key、额度用完时的备用 provider、决策模型，以及内置的提示词。",
    config: ["provider", "model", "baseUrl", "fallbackProviders", "env"],
    apis: ["/api/config", "/api/config/test", "/api/config/models/minimax", "/api/prompt-parts", "/api/provider/fallbacks", "/api/provider/rests", "/api/jev"],
    mounted: "page",
  },
  {
    key: "boxes",
    title: "Sandboxes",
    titleZh: "沙盒",
    about: "Installation settings and a link to Sandboxes for managing machines and updating images. Organisation installations also show quotas and directory sync.",
    aboutZh: "安装级设置和沙盒页入口。管理机器和更新镜像请打开沙盒页。组织版还显示配额和通讯录同步。",
    config: ["boxImage", "boxCpus", "boxes", "personalBoxQuota", "personBoxQuotas", "departmentBoxQuotas", "hostExec", "startupItem", "upgradeHour"],
    apis: ["/api/box/up", "/api/boxes", "/api/quotas", "/api/directories", "/api/box/image", "/api/diagnostics/resources", "/api/nodes", "/api/browser-sites", "/api/browser-sessions"],
    mounted: "page",
  },
  {
    key: "doors",
    title: "Channels",
    titleZh: "渠道",
    about: "The channels that open into this installation, the connectors linked to it, and the people waiting to be let in.",
    aboutZh: "通往这个安装的渠道、接入的连接器，以及在等着被放进来的人。",
    config: ["channelAllow"],
    apis: ["/api/channels", "/api/connectors"],
    mounted: "page",
  },
  {
    key: "team",
    title: "Team",
    titleZh: "团队",
    about: "Scopes, secrets, people and invites, service tokens for /api/v1, MCP servers, and the team's limits: paused agents, push budgets, spend limits, routines that keep failing, shared-memory review.",
    aboutZh: "权限范围、密钥、人员与邀请、/api/v1 的服务令牌、MCP 服务器，以及团队的各项上限：暂停的 agent、推送额度、花费上限、反复失败的定时任务、共享记忆审核。",
    config: ["mcpServers", "teamMemoryReview"],
    apis: ["/api/scopes", "/api/vault", "/api/principals", "/api/mcp", "/api/extensions/reload", "/api/agents/pauses", "/api/agents/push-budget", "/api/agents/spend-limits", "/api/schedules/runs", "/api/memory/team-review",
      "/api/client-tokens"],
    mounted: "page",
  },
  {
    key: "audit",
    title: "Audit",
    titleZh: "审计",
    about: "For an Admin: who did what to whom, when and from where, across the audit ledgers, by person, sandbox, kind and time — a bulk disposal of work with every item in it;"
      + " and a window's whole audit exported as one package checked offline.",
    aboutZh: "给管理员：一条跨审计账本的时间线——谁在何时、从哪里对谁做了什么（包括一次批量处置涉及的每一项工作），可按人、沙盒、操作类型和时间筛选；"
      + "以及把整个安装在一段时间内的审计记录导出成一个可离线校验的包。",
    config: [],
    apis: ["/api/audit", "/api/audit/export"],
    mounted: "rebuilt",
  },
  {
    key: "mine",
    title: "Mine",
    titleZh: "我的",
    about: "What is yours: your phones, your personal tokens for /api/v1, your MCP tokens, your standing approvals, what the gate would have asked you, what agents know about you, and whether you get a recap when you come back to a conversation.",
    aboutZh: "属于你的东西：你的手机、你的 /api/v1 个人令牌、你的 MCP token、你的长期批准、闸门本会问你的事，以及 agent 对你的了解。",
    config: [],
    apis: ["/api/devices", "/api/devices/pairing", "/api/devices/remove", "/api/mcp/tokens", "/api/policy", "/api/person", "/api/client-tokens"],
    mounted: "page",
  },
  {
    key: "memory",
    title: "Memory",
    titleZh: "记忆",
    about: "What each agent remembers, where each memory came from, and changing or removing it; what is proposed for the organisation's knowledge, approving it, and correcting what stands.",
    aboutZh: "每个 agent 记住了什么、每条记忆从哪里来，以及修改或删除它；提议写入组织知识的内容，批准它，以及为已有条目改错。",
    config: [],
    apis: ["/api/memory", "/api/org-knowledge", "/api/memory/org/items"],
    mounted: "page",
  },
  {
    key: "supervision",
    title: "Supervision",
    titleZh: "监督",
    about: "The watchdog that flags work which stops moving, the supervisor you can give a goal to watch through to the end, and the calibration of the model judges: how far each agrees with a person, and labelling their latest verdicts.",
    aboutZh: "看门狗：工作停滞时提醒你；监督者：你给它一个目标，它一直盯到结束；以及模型评判的校准：每个评判和人的判断有多一致，并给它最近的判决做标注。",
    config: [],
    apis: ["/api/supervision", "/api/calibration"],
    mounted: "script",
  },
  {
    key: "machine",
    title: "This computer",
    titleZh: "本机",
    about: "Whether agents may use this computer, and the folders connected for each agent — connected, allowed to change and disconnected only in the LumenBox app"
      + " on this computer, read-only until you allow changes; from another device, whether this computer is online."
      + " In the app, also what this machine is for: personal machine or personal + organisation, switched by joining or disconnecting organisations.",
    aboutZh: "智能体能不能使用本机，以及给每个智能体连接的文件夹——只能在本机的 LumenBox 应用里连接、允许修改和断开，允许修改之前只读；"
      + "从别的设备上能看到本机在不在线。在应用里还有这台机器的用途：个人的机器或个人 + 组织，靠加入或断开组织切换。",
    config: [],
    apis: ["/api/this-computer"],
    mounted: "script",
  },
  {
    key: "guests",
    title: "Guests",
    titleZh: "访客",
    about: "On an organisation only: every answer an agent gave a guest in a group chat, by group chat, agent and time, with the review's verdict — answers that promise something on the organisation's behalf or say what the knowledge does not are flagged red — the answers held for an Admin to approve, and which group chats review before sending. Who answers guests and the knowledge collections are in Team.",
    aboutZh: "只在组织里有：agent 在群里给访客的每一条回答，可按群、agent、时间查看，附审查结论——替组织许诺或说了知识里没有的内容会标红；等管理员批准的回答；以及哪些群先审后发。谁回答访客和知识集在「团队」里设置。",
    config: [],
    apis: ["/api/guests", "/api/guests/audit"],
    mounted: "script",
  },
  {
    key: "organisation",
    title: "Organisation",
    titleZh: "本组织",
    about: "On an organisation, for an Admin: the channel app members sign in with, the public address, and activating members, each with its state. Channels and Team keep the rest.",
    aboutZh: "只在组织里、给管理员：成员登录用的渠道应用、公开地址、激活成员，各带状态。其余设置在「渠道」和「团队」里。",
    config: [],
    apis: ["/api/channels", "/api/channels/public-url", "/api/activations"],
    mounted: "rebuilt",
  },
  {
    key: "organisations",
    title: "Organisations",
    titleZh: "组织",
    about: "The organisations this app is connected to, beside the single-machine installation: join one by its address or an invite link, open it, disconnect. Each one is also an entry in the column at the window's left edge, with your role there and its own counts; opening it shows the organisation's own page in this window. Only in the desktop app; each organisation's token is kept in the system keychain.",
    aboutZh: "这个 app 在单机部署之外连接的组织：用地址或邀请链接加入、打开、断开。每个组织也是窗口最左一栏里的一项，显示你在那里的角色和它自己的计数；打开后在这个窗口里显示组织自己的页面。只在桌面 app 里有；每个组织的令牌存在系统钥匙串里。",
    config: [],
    apis: [],
    mounted: "script",
  },
  {
    key: "skills",
    title: "Skills",
    titleZh: "技能",
    about: "Reusable skills available in your sandbox, their connector or setup readiness, and shared organisation skills.",
    aboutZh: "沙盒中可用的技能、连接授权与环境就绪状态，以及组织下发和共享的技能。",
    config: [],
    apis: ["/api/org-skills"],
    mounted: "rebuilt",
  },
  {
    key: "vault",
    title: "Secure store",
    titleZh: "密码与密钥保险箱",
    about: "Website credentials and API keys held safely for agents to use within their allowed scope without exposing plaintext in chat.",
    aboutZh: "安全保存网站登录凭据与接口密钥，供智能体在授权范围内使用且不在对话中暴露明文。",
    config: [],
    apis: ["/api/vault"],
    mounted: "rebuilt",
  },
  {
    key: "topology",
    title: "Members, sandboxes & machines",
    titleZh: "成员、沙盒与机器拓扑",
    about: "Organisation view of members, personal and team sandboxes, and host machines — collaboration map for members and resource lifecycle for admins.",
    aboutZh: "组织内的成员、个人与团队沙盒及计算机器映射：普通成员查看协作地图与自身沙盒状态，管理员管理资源与交接。",
    config: [],
    apis: ["/api/boxes"],
    mounted: "rebuilt",
  },
  {
    key: "system",
    title: "System",
    titleZh: "系统",
    about: "Runtime and component versions, Usage and Health report gateways, open runtime exceptions, the external event intake ledger, and global execution and archive governance.",
    aboutZh: "运行状态与组件版本、用量与运行状况报表入口、未处理异常、外部事件接入账本，以及全局运行与内部记录归档治理。",
    config: [],
    apis: ["/api/state", "/api/exceptions", "/api/event-ledger", "/api/usage-report", "/api/health-report", "/api/work-management", "/api/tasks/archive"],
    mounted: "rebuilt",
  },
];

export function settingsPane(key: string): SettingsPane {
  const pane = SETTINGS_PANES.find(p => p.key === key);
  if (pane === undefined) throw new Error(`no settings pane ${key}`);
  return pane;
}

/** The dialog's tab row: the panes in the markup, the first one on, each title a bundle key (`ui.pane.<key>`). */
export function renderSettingsTabs(): string {
  return SETTINGS_PANES.filter(pane => pane.mounted === "page")
    .map((pane, i) => `      <a href="#" class="tab${i === 0 ? " on" : ""}" data-settab="${pane.key}">{{ui.pane.${pane.key}}}</a>`)
    .join("\n");
}
