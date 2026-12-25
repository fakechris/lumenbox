/**
 * Words for the unified Settings panes refactored onto docs/138: Team, Audit, Guests and Supervision.
 */
export const UI_SETTINGS_PANES: Record<string, readonly [zh: string, en: string]> = {
  // Team sub-tabs & cards
  "ui.next.team.tab.people": ["成员与邀请", "Members & invites"],
  "ui.next.team.tab.access": ["权限范围与令牌", "Scopes & tokens"],
  "ui.next.team.tab.limits": ["额度与策略", "Budgets & policies"],
  "ui.next.team.tab.integrations": ["技能库与工具", "Skills & integrations"],
  "ui.next.team.peopleCount": ["{n}人", "{n}"],
  "ui.next.team.openVault": ["打开密码与密钥保险箱", "Open Secure store"],
  "ui.next.team.secretsLegacyNote": ["此处管理按智能体授权、沙盒使用开关及最近调用记录；日常新增或查看个人网站密码与接口密钥请前往「密码与密钥保险箱」。", "Manage per-agent grants, sandbox access toggles and last-used records here. Add or review everyday website logins and API keys in Secure store."],
  "ui.next.team.readFailed": ["{part}读取失败：{error}", "Could not read {part}: {error}"],
  "ui.next.team.part.scopes": ["权限范围", "Scopes"],
  "ui.next.team.part.vault": ["密钥", "Secrets"],
  "ui.next.team.part.mcp": ["MCP工具服务器", "MCP tool servers"],
  "ui.next.team.part.limits": ["额度与策略", "Budgets & policies"],
  "ui.next.team.pendingCount": ["待审{n}", "{n} pending"],
  "ui.next.team.inviteTitle": ["邀请成员或生成登录码", "Invite a member or issue a sign-in code"],
  "ui.next.team.pendingTitle": ["有效待用邀请码", "Active pending codes"],
  "ui.next.team.scopeCount": ["{n}个范围", "{n} scopes"],
  "ui.next.team.secretCount": ["{n}项密钥", "{n} secrets"],
  "ui.next.team.serverCount": ["{n}个服务器", "{n} servers"],

  // Audit filters, export strip & sandbox command stream
  "ui.next.audit.clearFilters": ["清空筛选", "Clear filters"],
  "ui.next.audit.loadedCount": ["已加载{n}条", "{n} loaded"],
  "ui.next.audit.loadedMore": ["已加载{n}条（还有更早记录）", "{n} loaded (older available)"],
  "ui.next.audit.windowLabel": ["时间窗口：{from}至{to}", "Window: {from} to {to}"],
  "ui.next.audit.sandboxCount": ["已捕获{n}条", "{n} captured"],
  "ui.next.audit.sandboxLoading": ["正在读取沙盒事件…", "Reading sandbox events…"],

  // Guests sub-tabs, honest paging & error state
  "ui.next.guests.tab.policy": ["接待策略", "Answering policy"],
  "ui.next.guests.tab.knowledge": ["访客知识库", "Knowledge base"],
  "ui.next.guests.tab.review": ["问答审查与日志", "Review & audit log"],
  "ui.next.guests.activeCount": ["{n}个智能体接待访客", "{n} answering guests"],
  "ui.next.guests.collectionCount": ["{n}个知识集", "{n} collections"],
  "ui.next.guests.entryCount": ["{n}条知识", "{n} entries"],
  "ui.next.guests.holdGroupTitle": ["先审后发规则（按群聊）", "Hold before sending (per group)"],
  "ui.next.guests.auditFailed": ["访客问答记录读取失败：{error}", "Could not read guest audit log: {error}"],
  "ui.next.guests.auditShown": ["当前显示前{shown}条，共{total}条", "Showing first {shown} of {total}"],
  "ui.next.guests.auditAll": ["共{n}条", "{n} total"],
  "ui.next.guests.showMore": ["显示更多（+{n}）", "Show more (+{n})"],
  "ui.next.guests.limitsTitle": ["回复频次与对话窗口", "Rate limit & reply window"],
  "ui.next.guests.personalTitle": ["访客功能仅限组织版", "Guests are organisation-only"],

  // Supervision sub-tabs & structured cards
  "ui.next.sup.tab.permissions": ["权限与护栏", "Permissions & guardrails"],
  "ui.next.sup.tab.watchdog": ["看门狗与监督运行", "Watchdog & runs"],
  "ui.next.sup.tab.calibration": ["评判校准", "Judge calibration"],
  "ui.next.sup.watchdogOnChip": ["已启用", "Enabled"],
  "ui.next.sup.watchdogOffChip": ["已停用", "Disabled"],
  "ui.next.sup.runsShown": ["当前显示前{shown}条，共{total}次运行", "Showing first {shown} of {total} runs"],
  "ui.next.sup.runsAll": ["共{n}次运行", "{n} runs"],
  "ui.next.sup.runsFailed": ["监督运行列表读取失败：{error}", "Could not read supervision runs: {error}"],
  "ui.next.sup.noRuns": ["暂无监督运行记录。", "No supervision runs yet."],
  "ui.next.sup.showMore": ["显示更多（+{n}）", "Show more (+{n})"],
  "ui.next.sup.countsUnavailable": ["读取失败，计数暂不可用", "Unavailable (load failed)"],
  "ui.next.cal.badge": ["待标{n}", "{n} to label"],
};
