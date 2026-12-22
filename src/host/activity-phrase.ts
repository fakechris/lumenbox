/**
 * What a tool call is doing, in a person's words (INV-783).
 *
 * The activity feed rendered `Ada → bash` and the task card `bash: python batch.py`. Both
 * are true and neither is what the person glancing at them wanted to know, which is
 * "what is it doing, roughly" — running a command, reading a file, opening a website.
 * `task-progress.ts` rightly refuses to turn tool calls into a progress number; this is
 * the other half: a phrase, not a number, and never a guess.
 *
 * Deterministic on purpose: a table from tool name to a template, plus one extractor
 * that picks the *safe* argument to show. Safe means: the program name of a command and
 * never the command (a command line carries tokens, paths and people's names); the
 * basename of a file and never its path; the hostname of a URL and never its path or
 * query (a query string is where the secrets and the search terms live). A tool this
 * table does not know — an MCP server's, an extension's — gets a generic phrase with the
 * tool's own display name, so a new integration is never rendered as nothing.
 *
 * Two languages, the same two as `i18n/locale.ts`. The caller says which; the page and
 * the card each already know the person's language, and the phrase does not second-guess
 * them.
 */

import { basename, posix } from "node:path";
import type { Locale } from "../i18n/locale.ts";
import { MCP_SEPARATOR } from "./mcp.ts";

/** One phrase in both languages. `{detail}` is where the safe argument goes, when there is one. */
interface Template {
  en: string;
  zh: string;
  /**
   * The same call as what a person is asked to allow, one sentence for the consent card and the line it leaves (INV-2398):
   * "Create the agent OpsOne", not `Ada: CreateAgent — {"name":…}`. The exact text the consent covers is shown on demand.
   */
  ask?: Phrase;
  /**
   * For a tool whose `action` decides what the call does, the phrase of each action (INV-2568): waiting on a background job or
   * stopping one is not "checking on" them. An action not listed, or none, is said with the template's own phrase.
   */
  actions?: Record<string, Phrase>;
}

/** One sentence in both languages. */
export interface Phrase { en: string; zh: string }

/** Longest detail shown; anything past it is not something a person reads at a glance. */
const DETAIL_MAX = 40;

/**
 * Every built-in tool, by the name `buildTools` offers it under. The guard test enumerates
 * the offered tools and fails when one is missing here, so a new tool cannot ship as
 * `Ada → NewTool`.
 */
const TEMPLATES: Record<string, Template> = {
  bash: { en: "running a command ({detail})", zh: "运行命令({detail})", ask: { en: "Run a command: {detail}", zh: "运行命令：{detail}" } },
  local_files: { en: "reading a folder on this computer ({detail})", zh: "读取本机文件夹({detail})" },
  local_copy: { en: "copying between this computer and the sandbox ({detail})", zh: "在本机和沙盒之间复制({detail})", ask: { en: "Copy a file onto this computer: {detail}", zh: "把文件复制到本机：{detail}" } },
  local_run: { en: "running a command on this computer ({detail})", zh: "在本机上运行命令({detail})", ask: { en: "Run a command on this computer: {detail}", zh: "在本机上运行命令：{detail}" } },
  RunOnHost: { en: "running a command on the host ({detail})", zh: "在主机上运行命令({detail})", ask: { en: "Run a command on your own computer: {detail}", zh: "在你自己的电脑上运行命令：{detail}" } },
  read_file: { en: "reading {detail}", zh: "读取文件 {detail}" },
  write_file: { en: "writing {detail}", zh: "写入文件 {detail}", ask: { en: "Write the file {detail}", zh: "写入文件 {detail}" } },
  edit_file: { en: "editing {detail}", zh: "编辑文件 {detail}", ask: { en: "Edit the file {detail}", zh: "编辑文件 {detail}" } },
  list_dir: { en: "listing a folder ({detail})", zh: "查看目录({detail})" },
  computer: { en: "using the desktop ({detail})", zh: "操作桌面({detail})", ask: { en: "Use the desktop ({detail})", zh: "操作桌面（{detail}）" } },
  HandOverDesktop: { en: "handing the desktop over to you", zh: "把桌面交给你" },
  WaitForControl: { en: "waiting for the desktop back", zh: "等待桌面交还" },
  browser_open: { en: "opening {detail}", zh: "打开网站 {detail}", ask: { en: "Open {detail}", zh: "打开网站 {detail}" } },
  browser_pages: { en: "switching browser tabs", zh: "切换浏览器标签页" },
  browser_snapshot: { en: "looking at the page", zh: "查看网页" },
  browser_verify_write: { en: "checking whether a submission went through", zh: "核对提交是否生效" },
  RunOperation: { en: "running a taught operation", zh: "运行已教会的操作", ask: { en: "Run a taught browser operation", zh: "运行一个已教会的浏览器操作" } },
  browser_read: { en: "reading the page", zh: "阅读网页" },
  browser_act: { en: "acting on the page ({detail})", zh: "操作网页({detail})", ask: { en: "Act on the page ({detail})", zh: "操作网页（{detail}）" } },
  browser_scroll: { en: "scrolling the page", zh: "滚动网页" },
  browser_wait_for: { en: "waiting for the page", zh: "等待网页加载" },
  browser_upload: { en: "uploading {detail} to the page", zh: "向网页上传 {detail}", ask: { en: "Upload {detail} to a web page", zh: "向网页上传 {detail}" } },
  browser_fill_secret: { en: "filling in a credential on the page", zh: "在网页上填入凭据", ask: { en: "Type a stored credential into the page", zh: "在网页上填入保存的凭据" } },
  NoteSiteLearning: { en: "noting how a website works", zh: "记下网站的使用方法" },
  WebFetch: { en: "fetching {detail}", zh: "抓取网页 {detail}", ask: { en: "Fetch {detail}", zh: "抓取网页 {detail}" } },
  PoppyDiscover: { en: "checking whether a site has a company agent", zh: "查看网站是否有企业 agent" },
  PoppyRequest: { en: "sending a signed request to a company", zh: "向企业发送签名请求", ask: { en: "Send a signed request to a company", zh: "向企业发送签名请求" } },
  PoppyConverse: { en: "talking to a company's agent", zh: "与企业的 agent 对话", ask: { en: "Send a message to a company's agent", zh: "给企业的智能体发消息" } },
  PoppyStatus: { en: "checking company connections", zh: "查看与企业的连接" },
  WebSearch: { en: "searching the web", zh: "搜索网络" },
  ReadFeishuDoc: { en: "reading a Feishu document", zh: "阅读飞书文档" },
  connector_request: { en: "calling {detail}", zh: "调用 {detail}", ask: { en: "Call {detail}", zh: "调用 {detail}" } },
  Fork: { en: "sending out {detail} subtasks", zh: "派出 {detail} 个子任务", ask: { en: "Send out {detail} subtasks", zh: "派出 {detail} 个子任务" } },
  Orchestrate: { en: "running a plan over {detail} items", zh: "按计划处理 {detail} 个条目", ask: { en: "Run a plan over {detail} items", zh: "按计划处理 {detail} 个条目" } },
  Delegate: { en: "handing work to a specialist engine", zh: "把工作交给专用引擎", ask: { en: "Hand work to a specialist engine", zh: "把工作交给专用引擎" } },
  Jobs: { en: "checking on background jobs", zh: "查看后台任务", actions: {
    wait: { en: "waiting for a background job to finish", zh: "等待后台任务结束" }, kill: { en: "stopping a background job", zh: "停止后台任务" } } },
  AskUser: { en: "asking you a question", zh: "向你提问" },
  AskSecret: { en: "asking you for a credential", zh: "向你请求凭据" },
  ShowUI: { en: "showing you a card", zh: "给你看一张卡片" },
  Tell: { en: "telling you something", zh: "告诉你一件事" },
  Reminder: { en: "setting itself a reminder", zh: "给自己设提醒", actions: {
    list: { en: "looking at its reminders", zh: "查看自己的提醒" }, cancel: { en: "cancelling a reminder", zh: "取消提醒" } } },
  Teammates: { en: "looking up teammates", zh: "查看队友" },
  SendToAgent: { en: "messaging a teammate", zh: "给队友发消息", ask: { en: "Send a message to a teammate", zh: "给队友发消息" } },
  CreateAgent: { en: "creating a teammate", zh: "创建队友", ask: { en: "Create the agent {detail}", zh: "新建智能体 {detail}" } },
  UpdateAgent: { en: "updating a teammate", zh: "更新队友", ask: { en: "Change the agent {detail}", zh: "修改智能体 {detail}" } },
  SetPlan: { en: "writing down the plan", zh: "写下计划" },
  Checkpoint: { en: "saving a checkpoint", zh: "保存进度点" },
  SetTodos: { en: "updating the to-do list ({detail})", zh: "更新待办清单({detail})" },
  ReadHistory: { en: "reading earlier conversation", zh: "回看之前的对话" },
  SearchHistory: { en: "searching earlier conversations", zh: "搜索之前的对话" },
  ReadKept: { en: "reading what it kept", zh: "查看保留的内容" },
  OtherThreads: { en: "checking other threads", zh: "查看其他会话" },
  Recall: { en: "recalling from memory", zh: "回忆记忆" },
  RememberFact: { en: "remembering a fact", zh: "记住一件事" },
  Promote: { en: "proposing something for the organisation's knowledge", zh: "提议写入组织知识" },
  OrgSkills: {
    en: "managing an organisation shared skill",
    zh: "处理组织共享技能",
    actions: {
      list: { en: "checking organisation shared skills", zh: "查看组织共享技能" },
      install: { en: "installing an organisation shared skill", zh: "安装组织共享技能" },
      inspect: { en: "comparing organisation skill versions", zh: "对比组织技能版本变化" },
      begin_update: { en: "preparing a local skill update", zh: "准备本地技能更新快照" },
      finish_update: { en: "updating a local skill from the organisation", zh: "完成本地技能升级" },
      revert: { en: "undoing a recent skill update", zh: "撤销最近的技能更新" },
    },
  },
  CorrectOrgKnowledge: { en: "correcting the organisation's knowledge", zh: "为组织知识改错" },
  Outbox: { en: "drafting something for you to approve", zh: "起草一条待你放行的内容" },
  Forget: { en: "forgetting a memory", zh: "忘记一条记忆" },
  ClaimWork: { en: "taking a piece of work", zh: "领取一项工作" },
  TaskProgress: { en: "recording task progress", zh: "记录任务进度" },
  Tasks: { en: "checking the task board", zh: "查看任务板" },
  DeliverFile: { en: "handing over a finished file", zh: "交付文件", ask: { en: "Hand over a file", zh: "交付文件" } },
  Comments: { en: "answering a comment on its work", zh: "回复工作上的评论", actions: {
    list: { en: "reading the comments on its work", zh: "查看工作上的评论" }, resolve: { en: "resolving a comment on its work", zh: "把工作上的评论标为已解决" } } },
  Verify: { en: "verifying with a recording", zh: "录像验证" },
  HandBack: { en: "handing a follow-up back", zh: "退回跟进消息" },
  Goal: { en: "working on the goal's checklist", zh: "整理目标清单" },
  PackTemplate: { en: "packing a template", zh: "打包模板" },
  NothingToSay: { en: "deciding it has nothing to add", zh: "确认无需回复" },
  ReportRoutineOutcome: { en: "recording routine outcome", zh: "申报定时任务结局" },
  SendRoutineMessage: { en: "sending a routine message through the host gate", zh: "通过宿主发送门外发例行消息" },
};

const GENERIC: Template = { en: "using {detail}", zh: "使用 {detail}" };

/** The tools this table knows, for the guard that checks every offered tool is one of them. */
export function phrasedTools(): string[] {
  return Object.keys(TEMPLATES);
}

export function hasPhraseTemplate(tool: string): boolean {
  return Object.hasOwn(TEMPLATES, tool);
}

function asRecord(input: unknown): Record<string, unknown> {
  return typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
}

function stringAt(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

function clamp(text: string): string {
  return text.length > DETAIL_MAX ? `${text.slice(0, DETAIL_MAX - 1)}…` : text;
}

/** The program a command line starts with — `python`, never `python batch.py --key …`. */
function programOf(command: string): string | undefined {
  // Skip leading `VAR=value` assignments and `sudo`/`env`, which are not the program; nor is the `cd <dir> &&` agents open with.
  const tokens = command.replace(/^(\s*cd\s+\S+\s*(&&|;)\s*)+/, "").trim().split(/\s+/);
  for (const token of tokens) {
    if (token === "" || /^[A-Za-z_][A-Za-z0-9_]*=/.test(token) || token === "sudo" || token === "env") continue;
    const program = posix.basename(token.replace(/^["']|["']$/g, ""));
    return program === "" ? undefined : program;
  }
  return undefined;
}

/** The host of a URL and nothing else — no path, no query, no credentials, no port. */
function hostnameOf(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    return parsed.hostname === "" ? undefined : parsed.hostname;
  } catch {
    return undefined;
  }
}

/**
 * The one argument of a call that is safe to show, or undefined when nothing is.
 *
 * Exported for the tests that pin what must *not* come out of here: a command line, a
 * directory, a URL's path or query.
 */
export function safeDetailOf(tool: string, input: unknown): string | undefined {
  const record = asRecord(input);
  switch (tool) {
    case "bash":
    case "RunOnHost":
    case "local_run": {
      const command = stringAt(record, "command");
      return command === undefined ? undefined : programOf(command);
    }
    case "read_file":
    case "write_file":
    case "edit_file":
    case "list_dir":
    case "local_files":
    case "browser_upload": {
      const path = stringAt(record, "path");
      if (path === undefined) return undefined;
      const name = basename(path);
      return name === "" ? undefined : clamp(name);
    }
    case "local_copy": {
      const name = basename(stringAt(record, "local") ?? "");
      return name === "" ? undefined : clamp(name);
    }
    case "browser_open":
    case "WebFetch": {
      const url = stringAt(record, "url");
      return url === undefined ? undefined : hostnameOf(url);
    }
    case "browser_act": {
      const action = stringAt(record, "action");
      return action === undefined ? undefined : clamp(action);
    }
    case "computer": {
      const actions = Array.isArray(record.actions) ? record.actions : [];
      const kinds = actions
        .map(entry => stringAt(asRecord(entry), "action"))
        .filter((kind): kind is string => kind !== undefined);
      return kinds.length === 0 ? undefined : clamp([...new Set(kinds)].join(", "));
    }
    case "Fork": {
      const briefs = Array.isArray(record.briefs) ? record.briefs.length : 0;
      return String(Math.max(briefs, 1));
    }
    case "Orchestrate": {
      const items = Array.isArray(record.items) ? record.items.length : 0;
      return String(Math.max(items, 1));
    }
    case "SetTodos": {
      const items = Array.isArray(record.items) ? record.items.length : undefined;
      return items === undefined ? undefined : String(items);
    }
    case "connector_request": {
      const connector = stringAt(record, "connector");
      const method = stringAt(record, "method");
      if (connector === undefined) return undefined;
      return clamp(method === undefined ? connector : `${connector} ${method.toUpperCase()}`);
    }
    default:
      return undefined;
  }
}

/** `linear__create_issue` reads as `create_issue on linear`; a plain unknown name is itself. */
function displayNameOf(tool: string, locale: Locale): string {
  const at = tool.indexOf(MCP_SEPARATOR);
  if (at > 0) {
    const server = tool.slice(0, at);
    const name = tool.slice(at + MCP_SEPARATOR.length);
    return locale === "zh" ? `${server} 的 ${name}` : `${name} on ${server}`;
  }
  return tool;
}

/** Drop the `({detail})` or ` {detail}` slot cleanly when there is nothing to put in it. */
function fill(template: string, detail: string | undefined): string {
  if (detail !== undefined) return template.replace("{detail}", detail);
  return template
    .replace(/\s*[（(]\{detail\}[)）]/, "")
    .replace(/\s*\{detail\}/, "")
    .trim();
}

/** The phrase for one tool call, in one language. */
export function activityPhrase(tool: string, input: unknown, locale: Locale): string {
  const template = TEMPLATES[tool];
  if (template === undefined) return fill(GENERIC[locale], displayNameOf(tool, locale));
  const action = stringAt(asRecord(input), "action"), own = action === undefined ? undefined : template.actions?.[action];
  return fill((own ?? template)[locale], safeDetailOf(tool, input));
}

/** The argument a consent sentence names: the command itself (it is what is consented to), an agent's name, else the safe one. */
function askDetailOf(tool: string, input: unknown): string | undefined {
  const record = asRecord(input);
  if (tool === "bash" || tool === "RunOnHost" || tool === "local_run") return clip(stringAt(record, "command"), ASK_DETAIL_MAX);
  if (tool === "CreateAgent" || tool === "UpdateAgent") return clip(stringAt(record, "name"), DETAIL_MAX);
  return safeDetailOf(tool, input);
}

const ASK_DETAIL_MAX = 80;
const clip = (text: string | undefined, max: number): string | undefined => text === undefined || text.length <= max ? text : `${text.slice(0, max - 1)}…`;

/**
 * What a person is asked to allow, in both languages (INV-2398). A tool with no sentence of its own is named with its
 * arguments cut short: never a whole JSON blob, and never nothing.
 */
export function consentPhrases(tool: string, input: unknown): Phrase {
  // A copy onto this computer that replaces a file is its own sentence (INV-2394): the card and its line say "overwrite".
  if (tool === "local_copy" && asRecord(input).replace === true) return { en: fill("Overwrite a file on this computer: {detail}", askDetailOf(tool, input)), zh: fill("覆盖本机上的文件：{detail}", askDetailOf(tool, input)) };
  const ask = TEMPLATES[tool]?.ask, detail = ask === undefined ? undefined : askDetailOf(tool, input);
  if (ask !== undefined) return { en: fill(ask.en, detail), zh: fill(ask.zh, detail) };
  const args = clip(JSON.stringify(input ?? {}), ASK_DETAIL_MAX);
  return { en: `${displayNameOf(tool, "en")} ${args}`, zh: `${displayNameOf(tool, "zh")} ${args}` };
}

/** Both languages at once, for an event that is stored before anyone's language is known. */
export function activityPhrases(tool: string, input: unknown): { en: string; zh: string } {
  return { en: activityPhrase(tool, input, "en"), zh: activityPhrase(tool, input, "zh") };
}
