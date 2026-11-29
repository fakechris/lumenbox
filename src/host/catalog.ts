/** The built-in catalog — experts, crews, connectors, shelf templates; what each is and how it installs are docs/94. */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ALL_MCP_TOOLS } from "./scopes.ts";
import type { Locale } from "../i18n/locale.ts";

/** On disk next to this module: hub skills and expert personas. */
export function catalogDataDir(): string {
  return fileURLToPath(new URL("./catalog-data", import.meta.url));
}

function persona(slug: string): string {
  return readFileSync(join(catalogDataDir(), "experts", `${slug}.md`), "utf8").trim();
}

/**
 * The built-in templates a person picks from: each a whole working agent — persona, memories, skills with their full
 * SKILL.md, routines, connectors — written for this app, as a folder (or one file) directly under `templates/`.
 *
 * Two folders beside them are not on the list. `templates/legacy/` holds the ported ones this list replaced (INV-2371):
 * they still import by path. `templates/members/` holds the agents a team template makes, when one needs what a
 * persona alone cannot carry (a routine, a connector); `CATALOG_CREWS` names them.
 */
export interface ShelfTemplate {
  slug: string;
  name: string;
  title: string;
  description: string;
  /** The same line in Chinese, beside the English in the template file (INV-1702); the shelf reads it by `descriptionIn`. */
  descriptionZh?: string;
  /** The name and the title in Chinese, and the field of work the list is narrowed by; all beside the English in `profile`. */
  nameZh?: string;
  titleZh?: string;
  domain?: string;
  createdBy?: string;
  source?: string;
  skills: string[];
  routines: string[];
  connectors: string[];
  memoryCount: number;
  path: string;
}

type ListedProfile = { name?: string; title?: string; description?: string; descriptionZh?: string; nameZh?: string; titleZh?: string; domain?: string };

/** What the list reads from a template's profile beside its English name and line: the Chinese, and the field of work. */
function listed(profile: ListedProfile): Pick<ShelfTemplate, "descriptionZh" | "nameZh" | "titleZh" | "domain"> {
  const said = (value: unknown) => (typeof value === "string" && value.trim() !== "" ? value.trim() : undefined);
  const [descriptionZh, nameZh, titleZh, domain] = [said(profile.descriptionZh), said(profile.nameZh), said(profile.titleZh), said(profile.domain)];
  return { ...(descriptionZh ? { descriptionZh } : {}), ...(nameZh ? { nameZh } : {}), ...(titleZh ? { titleZh } : {}), ...(domain ? { domain } : {}) };
}

/** The ported templates the list no longer shows (INV-2371): kept as files, imported by path. */
export function legacyTemplatePaths(): string[] {
  const dir = join(catalogDataDir(), "templates", "legacy");
  return existsSync(dir) ? readdirSync(dir).filter(name => name.endsWith(".lumenbox-template.json")).sort().map(name => join(dir, name)) : [];
}

/** Where a team template's member lives, when it is a whole template and not a persona in `CATALOG_EXPERTS`. */
export function memberTemplatePath(slug: string): string | undefined {
  const dir = join(catalogDataDir(), "templates", "members", slug);
  return /^[a-z0-9][a-z0-9-]*$/.test(slug) && existsSync(join(dir, "template.json")) ? dir : undefined;
}

export function shelfTemplates(): ShelfTemplate[] {
  const dir = join(catalogDataDir(), "templates");
  if (!existsSync(dir)) return [];

  // v1: single JSON files
  const jsonTemplates = readdirSync(dir)
    .filter(name => name.endsWith(".lumenbox-template.json"))
    .sort()
    .flatMap(name => {
      try {
        const raw = JSON.parse(readFileSync(join(dir, name), "utf8")) as {
          profile?: ListedProfile;
          skills?: { name?: string; slug?: string }[];
          routines?: { name?: string; slug?: string }[];
          connectors?: unknown[];
          memory?: unknown[];
          meta?: { createdBy?: string; grokListingId?: string; grokShareId?: string };
        };
        const profile = raw.profile ?? {};
        return [{
          slug: name.replace(/\.lumenbox-template\.json$/, ""),
          name: profile.name ?? name,
          title: profile.title ?? "",
          description: profile.description ?? "",
          ...listed(profile),
          ...(raw.meta?.createdBy !== undefined ? { createdBy: raw.meta.createdBy } : {}),
          ...(raw.meta?.grokListingId !== undefined ? { source: `grok:${raw.meta.grokListingId}` } : {}),
          skills: (raw.skills ?? []).map(skill => skill.name ?? skill.slug ?? "").filter(s => s !== ""),
          routines: (raw.routines ?? []).map(routine => routine.name ?? routine.slug ?? "").filter(r => r !== ""),
          connectors: (raw.connectors ?? []).map(c => (typeof c === "string" ? c : String((c as { name?: string }).name ?? ""))).filter(c => c !== ""),
          memoryCount: (raw.memory ?? []).length,
          path: join(dir, name),
        }];
      } catch {
        return [];
      }
    });

  // v2: directory-based templates (a directory with template.json inside)
  // Scanned inline to avoid circular dependency (template-directory → template → catalog).
  const dirTemplates: ShelfTemplate[] = readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && existsSync(join(dir, entry.name, "template.json")))
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap(entry => {
      try {
        const tplDir = join(dir, entry.name);
        const manifest = JSON.parse(readFileSync(join(tplDir, "template.json"), "utf8")) as {
          profile?: ListedProfile;
          memory?: unknown[];
          connectors?: unknown[];
          meta?: { createdBy?: string };
        };
        const profile = manifest.profile ?? {};
        const scanSubdir = (sub: string) => {
          const subDir = join(tplDir, sub);
          if (!existsSync(subDir)) return [] as string[];
          return readdirSync(subDir, { withFileTypes: true })
            .filter(e => e.isDirectory() && existsSync(join(subDir, e.name, "SKILL.md")))
            .map(e => e.name);
        };
        return [{
          slug: entry.name,
          name: profile.name ?? entry.name,
          title: profile.title ?? "",
          description: profile.description ?? "",
          ...listed(profile),
          ...(manifest.meta?.createdBy !== undefined ? { createdBy: manifest.meta.createdBy } : {}),
          skills: scanSubdir("skills"),
          routines: scanSubdir("routines"),
          connectors: (manifest.connectors ?? []).map(c => (typeof c === "string" ? c : String((c as { name?: string }).name ?? ""))).filter(c => c !== ""),
          memoryCount: (manifest.memory ?? []).length,
          path: tplDir,
        }];
      } catch {
        return [];
      }
    });

  // Merge, dedup by slug (JSON wins if both exist), sort by slug
  const seen = new Set(jsonTemplates.map(t => t.slug));
  return [...jsonTemplates, ...dirTemplates.filter(t => !seen.has(t.slug))].sort((a, b) => a.slug.localeCompare(b.slug));
}

/** A shelf template's line in the reader's language: English when the file carries no Chinese (INV-1702). */
export function descriptionIn(template: { description: string; descriptionZh?: string }, locale: Locale): string {
  return locale === "zh" && template.descriptionZh !== undefined ? template.descriptionZh : template.description;
}

/** The shelf as the templates page lists it, each line in the reader's language; stamping one reads it with `readTemplateAt`, file or folder. */
export function shelfListing(locale: Locale) {
  return shelfTemplates().map(t => ({
    slug: t.slug, name: locale === "zh" ? t.nameZh ?? t.name : t.name, title: locale === "zh" ? t.titleZh ?? t.title : t.title, description: descriptionIn(t, locale),
    ...(t.domain !== undefined ? { domain: t.domain } : {}),
    ...(t.createdBy !== undefined ? { createdBy: t.createdBy } : {}),
    skills: t.skills, routines: t.routines, connectors: t.connectors, memoryCount: t.memoryCount,
  }));
}

/** Skill-hub packages we actually vendored. Missing SKILL.md is not a skill. */
export function hubSkillSlugs(): string[] {
  const dir = join(catalogDataDir(), "skills");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter(name => existsSync(join(dir, name, "SKILL.md")))
    .sort();
}

/** Files, tasks, memory, teammates. No browser, no desktop, no team-building. */
export const DESK_TOOLS: readonly string[] = [
  "bash",
  "Jobs",
  "read_file",
  "write_file",
  "edit_file",
  "list_dir",
  "SetPlan",
  "SetTodos",
  "ReadHistory", "SearchHistory",
  "RememberFact",
  "Recall",
  "Teammates",
  "SendToAgent",
  "AskUser",
  "AskSecret",
  "HandOverDesktop",
  "ShowUI",
  "OtherThreads",
  "Tasks",
  "ClaimWork",
  // The MCP services the box carries (INV-759); without it a connected Notion or Linear is invisible.
  ALL_MCP_TOOLS,
];

/** Desk plus the open web. For work that has to cite a page. */
export const WEB_TOOLS: readonly string[] = [
  ...DESK_TOOLS,
  "browser_open",
  "browser_snapshot",
  "browser_read",
  "browser_act",
  "browser_scroll",
  "browser_wait_for",
  "WebFetch",
  "WebSearch",
  "ReadFeishuDoc",
];

/** Desk plus delegated coding engines. No browser: the engine reads the repo. */
export const CODE_TOOLS: readonly string[] = [...DESK_TOOLS, "Delegate"];
/** The desk plus building the team: the one role that creates and adjusts agents. */
export const TEAM_TOOLS: readonly string[] = [...new Set([...DESK_TOOLS, "CreateAgent", "UpdateAgent", "Tasks", "SendToAgent"])];

export type CatalogDomain = "engineering" | "media" | "data" | "product" | "sales" | "office" | "security";

export interface CatalogExpert {
  slug: string;
  domain: CatalogDomain;
  name: string;
  title: string;
  /** One line for menus and the CreateAgent tool description. */
  summary: string;
  /** The line in Chinese, for the page (INV-1686); the tool description keeps the English. */
  summaryZh: string;
  /** Standing identity. Re-read every turn; never a briefing. */
  description: string;
  tools: readonly string[];
  /** Starter skills this role is written to use. Not bound; they are global. */
  skills: readonly string[];
}

export interface CatalogCrew {
  slug: string;
  domain: CatalogDomain;
  name: string;
  /** The name where the page is in English; the Chinese name when there is none. */
  nameEn?: string;
  summary: string;
  summaryZh: string;
  /** Who it makes, in the order they are added: a slug in `CATALOG_EXPERTS`, or a folder in `templates/members/`. */
  members: readonly string[];
}

export interface CatalogConnector {
  slug: string;
  name: string;
  summary: string;
  /** How it actually exists here. Honest about missing halves. */
  how: string;
}

export const CATALOG_EXPERTS: readonly CatalogExpert[] = [
  {
    // First on the shelf: the answer to "where do I start a team" (docs/39 §3). Interviews,
    // proposes lanes with four-part personas, creates on a yes, files first work as
    // proposals, then stays and stays quiet.
    slug: "designer",
    domain: "engineering",
    name: "设计",
    title: "组队者",
    summary: "Interviews you, proposes a small team with clear lanes, creates it on your yes, then stays quiet.",
    summaryZh: "先问你几个问题，提出一支分工清楚的小团队，你同意后把它建好，然后安静待命。",
    description: persona("designer"),
    tools: TEAM_TOOLS,
    skills: ["grill-me", "deep-research"],
  },
  {
    slug: "lin",
    domain: "engineering",
    name: "Lin",
    title: "工程师",
    summary: "Writes and verifies code; small changes by hand, large ones through a coding engine.",
    summaryZh: "写代码并验证；小改动亲手做，大改动交给编码引擎。",
    description: persona("lin"),
    tools: CODE_TOOLS,
    skills: ["diagnose", "fullstack-dev", "grill-me", "code-review"],
  },
  {
    slug: "heng",
    domain: "engineering",
    name: "Heng",
    title: "审查",
    summary: "Reviews a change for correctness and security; writes the review, does not rewrite the repo.",
    summaryZh: "审查改动的正确性和安全性；只写审查意见，不改仓库。",
    description: persona("heng"),
    // No MCP services, like the starter team's reviewer: a service's tool may write, and a review
    // that can change what it reviews is no longer one.
    tools: DESK_TOOLS.filter(tool => tool !== ALL_MCP_TOOLS),
    skills: ["code-review", "diagnose", "fullstack-dev"],
  },
  {
    slug: "mo",
    domain: "product",
    name: "Mo",
    title: "产品",
    summary: "Turns a vague wish into a spec someone can build; does not implement it.",
    summaryZh: "把模糊的想法变成别人能照着做的需求说明；不负责实现。",
    description: persona("mo"),
    tools: [...DESK_TOOLS, "ReadFeishuDoc"],
    skills: ["grill-me", "market-researcher", "deep-research"],
  },
  {
    slug: "jian",
    domain: "media",
    name: "Jian",
    title: "主笔",
    summary: "Long-form writing a person will finish: articles, briefs, explainers.",
    summaryZh: "让人愿意读完的长文：文章、简报、解读。",
    description: persona("jian"),
    tools: WEB_TOOLS,
    skills: ["khazix-writer", "humanizer", "wechat-longform"],
  },
  {
    slug: "he",
    domain: "media",
    name: "He",
    title: "种草",
    summary: "Xiaohongshu-shaped notes: title, cover line, body, a few variants.",
    summaryZh: "小红书风格的笔记：标题、封面文案、正文，再加几个变体。",
    description: persona("he"),
    tools: WEB_TOOLS,
    skills: ["xiaohongshu-note", "marketing-skills", "humanizer", "content-repurposer"],
  },
  {
    slug: "jing",
    domain: "media",
    name: "Jing",
    title: "编剧",
    summary: "Spoken short-video scripts: hook, body, ask. Not footage.",
    summaryZh: "口播短视频脚本：开头钩子、正文、行动号召。不含拍摄素材。",
    description: persona("jing"),
    tools: DESK_TOOLS,
    skills: ["short-video-script", "content-repurposer", "humanizer"],
  },
  {
    slug: "xi",
    domain: "data",
    name: "Xi",
    title: "分析师",
    summary: "Turns a table into sentences a person can act on, with sources on every number.",
    summaryZh: "把表格变成人能据此行动的句子，每个数字都注明来源。",
    description: persona("xi"),
    tools: WEB_TOOLS,
    skills: ["data-brief", "minimax-xlsx", "deep-research", "market-researcher"],
  },
];

export const CATALOG_CREWS: readonly CatalogCrew[] = [
  {
    slug: "ship",
    domain: "engineering",
    name: "研发团队",
    nameEn: "Engineering team",
    summary: "Product specifies, engineering builds, review is a different person.",
    summaryZh: "产品写需求，工程来实现，审查由另一个人来做。",
    members: ["mo", "lin", "heng"],
  },
  {
    slug: "media-desk",
    domain: "media",
    name: "内容团队",
    nameEn: "Content team",
    summary: "One source, three forms: long article, Xiaohongshu note, short-video script.",
    summaryZh: "一份素材，三种形式：长文、小红书笔记、短视频脚本。",
    members: ["jian", "he", "jing"],
  },
  // The four below carry routines and connectors, so each member is a whole template in templates/members (INV-2371).
  {
    slug: "sales-desk",
    domain: "sales",
    name: "销售团队",
    nameEn: "Sales team",
    summary: "Each weekday morning, a brief on customers and leads in your chat; follow-ups drafted for you to send.",
    summaryZh: "每个工作日早上把客户和线索晨报发到你的群里；跟进消息替你起草，由你来发。",
    members: ["sales-brief", "sales-follow-up"],
  },
  {
    slug: "data-desk",
    domain: "data",
    name: "数据团队",
    nameEn: "Data team",
    summary: "Answers questions from your warehouse with read-only queries, checked by a second agent; refuses anything that writes.",
    summaryZh: "用只读查询回答关于数仓的问题，由另一个智能体复核；任何写操作一律拒绝。",
    members: ["data-analyst", "data-checker"],
  },
  {
    slug: "pm-desk",
    domain: "product",
    name: "产品团队",
    nameEn: "Product team",
    summary: "Reads the task board through the week and writes the product report each Friday.",
    summaryZh: "一周里汇总任务板，每周五写出产品周报。",
    members: ["pm-board", "pm-report"],
  },
  {
    slug: "review-desk",
    domain: "media",
    name: "审核团队",
    nameEn: "Review team",
    summary: "Takes content from draft to published: one prepares it, a reviewer must pass it, one publishes only what passed.",
    summaryZh: "把内容从稿子送到发布：一个整理，审核人把关，通过的才由另一个发布。",
    members: ["review-editor", "review-gate", "review-publisher"],
  },
];

export const CATALOG_CONNECTORS: readonly CatalogConnector[] = [
  {
    slug: "feishu",
    name: "飞书",
    summary: "The Feishu channel, plus reading cloud docs.",
    how:
      "A configured Feishu bot receives and sends in groups. ReadFeishuDoc reads docx and wiki; " +
      "sheets and bitables are not writable from here yet. Not a full office suite.",
  },
  {
    slug: "dingtalk",
    name: "钉钉",
    summary: "The DingTalk channel.",
    how: "A configured DingTalk bot receives and sends. Same shape as Feishu: a channel, not a CLI for every DingTalk product.",
  },
  {
    slug: "browser",
    name: "浏览器",
    summary: "The box browser: open, click, read.",
    how: "browser_* tools on the agent's desktop. No separate vendor login store; sites that need an account have to be signed in on that display.",
  },
  {
    slug: "mcp",
    name: "MCP",
    summary: "External services attached as tools.",
    how:
      "Named in config mcpServers. Unconfigured means none — the catalog does not invent " +
      "GitHub, Notion or 1688. Adding a server is an operator act, not a specialist's.",
  },
];

/** A catalog line in the reader's language (INV-1686). */
export function summaryIn(entry: { summary: string; summaryZh: string }, locale: Locale): string {
  return locale === "zh" ? entry.summaryZh : entry.summary;
}

export function expertNamed(slug: string): CatalogExpert | undefined {
  return CATALOG_EXPERTS.find(entry => entry.slug === slug);
}

export function crewNamed(slug: string): CatalogCrew | undefined {
  return CATALOG_CREWS.find(entry => entry.slug === slug);
}

/**
 * The team a catalog install puts its new agents on (docs/45): a crew arrives as a team named
 * after the crew, so its members are found together without anyone tidying up; a single
 * expert joins none. Every install path asks here — the web routes and CreateAgent alike.
 */
export function crewTeam(slug: string): string[] {
  return crewNamed(slug) !== undefined ? [slug] : [];
}

/** The expert rows a slug will install: one expert, or every member of a crew. */
export function profilesFor(slug: string): CatalogExpert[] | undefined {
  const expert = expertNamed(slug);
  if (expert !== undefined) return [expert];
  const crew = crewNamed(slug);
  if (crew === undefined) return undefined;
  const members: CatalogExpert[] = [];
  for (const member of crew.members) {
    const row = expertNamed(member);
    if (row === undefined) return undefined;
    members.push(row);
  }
  return members;
}

/**
 * Tools the new agent may hold: the catalog's list, cut down to what the creator
 * actually has. An unrestricted creator (undefined) keeps the catalog list.
 */
export function intersectTools(
  wanted: readonly string[],
  held: readonly string[] | undefined
): readonly string[] {
  if (held === undefined) return wanted;
  return wanted.filter(name => held.includes(name));
}

/** A team template with a member that is a whole template: it carries routines, so a person adds it from the page. */
function madeOnThePage(crew: CatalogCrew): boolean {
  return crew.members.some(member => expertNamed(member) === undefined);
}

/** Compact menu for the CreateAgent tool description. */
export function catalogMenu(): string {
  const experts = CATALOG_EXPERTS.map(
    entry => `${entry.slug} (${entry.title}: ${entry.summary})`
  ).join(" ");
  const line = (entry: CatalogCrew) => `${entry.slug} (${entry.name}: ${entry.summary})`;
  const crews = CATALOG_CREWS.filter(entry => !madeOnThePage(entry)).map(line).join(" ");
  const onPage = CATALOG_CREWS.filter(madeOnThePage).map(line).join(" ");
  return (
    `Built-in catalog — pass from as the slug after the user agrees. Experts: ${experts}. ` +
    `Crews (several agents): ${crews}. Prefer a catalog row over inventing a similar persona.` +
    // These carry routines and connectors, which CreateAgent does not install: the person adds them.
    (onPage === ""
      ? ""
      : ` Team templates the person adds themselves (the plus, then "From a template"): ${onPage}. When the work is one of these, ` +
        "recommend it by name and say where to press; do not pass it as from, and do not invent a similar team.")
  );
}
