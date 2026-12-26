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
    about: "Primary model provider and key, web search key, unattended work effort level, fallback providers, judge model, and built-in prompt parts.",
    aboutZh: "主模型供应商与密钥、联网搜索密钥、无人值守努力程度、备用供应商、决策模型，以及内置提示词规则。",
    config: ["provider", "model", "baseUrl", "fallbackProviders", "env"],
    apis: ["/api/config", "/api/config/test", "/api/config/models/minimax", "/api/prompt-parts", "/api/provider/fallbacks", "/api/provider/rests", "/api/jev", "/api/long-work"],
    mounted: "page",
  },
  {
    key: "boxes",
    title: "Sandboxes",
    titleZh: "沙盒",
    about: "Sandbox overview, connected devices, region and allowed browser sites, startup and image settings, plus organisation quotas and enrolled nodes.",
    aboutZh: "沙盒概览与设备入口、区域与浏览器内网白名单、启动与镜像设置；组织部署还包含配额与节点管理。",
    config: ["boxImage", "boxCpus", "boxes", "personalBoxQuota", "personBoxQuotas", "departmentBoxQuotas", "hostExec", "startupItem", "upgradeHour"],
    apis: ["/api/box/up", "/api/boxes", "/api/quotas", "/api/directories", "/api/box/image", "/api/nodes", "/api/browser-sites", "/api/browser-sessions"],
    mounted: "page",
  },
  {
    key: "doors",
    title: "Channels",
    titleZh: "渠道",
    about: "Connected apps and MCP servers, IM chat channels, OAuth connectors, and people waiting for access.",
    aboutZh: "已连接的应用与 MCP 服务器、即时通讯渠道、OAuth 连接器，以及等待准入的联系人。",
    config: ["channelAllow"],
    apis: ["/api/channels", "/api/connectors", "/api/apps"],
    mounted: "page",
  },
  {
    key: "team",
    title: "Team",
    titleZh: "团队",
    about: "Scopes, secrets, people and invites, service tokens for /api/v1, MCP tool servers, and team limits: paused agents, push budgets, spend limits, failing routines, and shared-memory review.",
    aboutZh: "权限范围、密钥授权、成员与邀请、/api/v1 服务令牌、MCP 工具服务器，以及团队上限：暂停的智能体、推送额度、花费上限、反复失败的例行任务与共享记忆审核。",
    config: ["mcpServers", "teamMemoryReview"],
    apis: ["/api/scopes", "/api/vault", "/api/principals", "/api/mcp", "/api/extensions/reload", "/api/agents/pauses", "/api/agents/push-budget", "/api/agents/spend-limits", "/api/schedules/runs", "/api/memory/team-review",
      "/api/client-tokens"],
    mounted: "page",
  },
  {
    key: "audit",
    title: "Audit",
    titleZh: "审计",
    about: "For an Admin: two audit ledgers under one roof — the administration timeline across ledgers (with offline-verifiable window export) and the live sandbox command and window stream (xwatchdog).",
    aboutZh: "给管理员：在同一处查看两类审计账本——跨账本的管理与权限操作时间线（支持按窗口导出可离线校验的审计包），以及沙盒内命令与焦点窗口的实时记录（xwatchdog）。",
    config: [],
    apis: ["/api/audit", "/api/audit/export", "/api/xwatchdog/events"],
    mounted: "rebuilt",
  },
  {
    key: "mine",
    title: "Mine",
    titleZh: "我的",
    about: "Your personal profile, paired phones, personal /api/v1 and MCP tokens, standing approvals, shadow checks, and conversation recap preference.",
    aboutZh: "你的个人档案、已配对手机、/api/v1 个人令牌与 MCP 令牌、长期批准、策略试运行记录，以及智能体对你的了解。",
    config: [],
    apis: ["/api/devices", "/api/devices/pairing", "/api/devices/remove", "/api/mcp/tokens", "/api/policy", "/api/person", "/api/client-tokens"],
    mounted: "page",
  },
  {
    key: "memory",
    title: "Memory",
    titleZh: "记忆",
    about: "What each agent remembers, where each memory came from, and organisation knowledge proposals and verified entries.",
    aboutZh: "每个智能体记住了什么、每条记忆的来源与修改删除，以及组织知识提议审核与条目纠错。",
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
    about: "On an organisation only: which agents answer guests and from which knowledge collections, the knowledge base itself, rate limits, held answers waiting for review, and the guest Q&A audit log.",
    aboutZh: "只在组织里有：决定哪些智能体接待群聊访客、使用哪些知识集与频次限制，维护访客知识库，并审查待放行回答与历史问答记录。",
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
    about: "Organisations connected to this desktop app beside your single-machine installation: join by address or invite link, open, or disconnect. Tokens stay in the system keychain.",
    aboutZh: "桌面应用在单机部署之外连接的组织：通过地址或邀请链接加入、打开或断开；令牌仅保存在系统钥匙串中。",
    config: [],
    apis: [],
    mounted: "script",
  },
  {
    key: "skills",
    title: "Skills",
    titleZh: "技能",
    about: "Installed sandbox skills, shared catalogs, desktop teaching drafts, and organisation skill library management.",
    aboutZh: "沙盒已安装技能、共享技能目录、桌面示范学习草稿，以及组织技能库管理。",
    config: [],
    apis: ["/api/skills/health", "/api/org-skills", "/api/teaching-drafts"],
    mounted: "rebuilt",
  },
  {
    key: "vault",
    title: "Secrets",
    titleZh: "凭据与密钥",
    about: "Website logins and API keys stored for agents within their allowed scope without exposing plaintext in chat.",
    aboutZh: "安全保存网站登录凭据与接口密钥，供智能体在授权范围内使用且不在对话中暴露明文。",
    config: [],
    apis: ["/api/secure-store", "/api/vault"],
    mounted: "rebuilt",
  },
  {
    key: "topology",
    title: "Topology",
    titleZh: "资源拓扑",
    about: "Organisation map of staff members, personal and team sandboxes, and compute machines, with admin blast-radius preview.",
    aboutZh: "组织内的成员、个人与团队沙盒及计算机器映射：普通成员查看协作地图，管理员评估节点影响范围与交接。",
    config: [],
    apis: ["/api/org-topology", "/api/boxes"],
    mounted: "rebuilt",
  },
  {
    key: "system",
    title: "System",
    titleZh: "系统",
    about: "Runtime and component versions, Usage and Health gateways, open exceptions, external event intake, execution and archive governance, and host process diagnostics.",
    aboutZh: "运行状态与组件版本、用量与运行状况报表入口、未处理异常、外部事件接入账本、全局治理与机器进程诊断。",
    config: [],
    apis: ["/api/state", "/api/exceptions", "/api/event-ledger", "/api/usage-report", "/api/health-report", "/api/work-management", "/api/tasks/archive", "/api/diagnostics/resources"],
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
