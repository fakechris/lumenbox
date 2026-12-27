<!-- doc: reference-skills.zh
     title: 参考：随附的 skill
     family: manual
     status: current
     covers: reference-skills
     updated: generated
     generated: true
-->
# 参考：随附的 skill

[English](reference-skills.md) · 中文。本页由 `scripts/docs-reference.mjs` 生成，来源：`starterSkillsWithEvals()`（src/host/starter-skills.ts）和 `hubSkillSlugs()`（src/host/catalog.ts，包在 src/host/catalog-data/skills 里）。
本页与来源不一致时 `npm test` 会失败；改来源，然后运行 `node scripts/docs-reference.mjs --write`。

新沙盒默认安装 7 项（research-brief、data-brief、skill-authoring、check-before-delivering、acting-for-them、forget、ops-duty），其他技能可在设置的扩展页添加。**运行方式**是 skill 自己的 `schedule:` 或 `trigger:`；没有的话，请求与它的说明相符时才会读它。说明来自 skill 本身，保持原文。

| slug | 名称 | 说明 | 运行方式 | 来源 |
|---|---|---|---|---|
| `acting-for-them` | acting-for-them | Use when you send or reply as the person, hit a login, 2FA or password page, touch their calendar, need a service with no connector, or take a turn in a group room. | 按需 | hub |
| `check-before-delivering` | check-before-delivering | Before handing a person a file you made (docx, xlsx, pptx, pdf, csv, an image), open the result and check it against the request. | 按需 | starter |
| `code-review` | code-review | Use when someone asks you to review a change, a diff, a PR or some code (review, 代码评审, 看一下这个改动) for correctness, security and tests. | 按需 | starter |
| `code-work` | code-work | Use when someone asks for coding work in a repository (build, fix, refactor, find out how code behaves), or to read or act on GitHub repos, pull requests, issues or CI runs. | 按需 | hub |
| `content-repurposer` | content-repurposer | Transform long-form content into platform-optimized snippets. | 按需 | hub |
| `daily-research-digest` | daily-research-digest | Read one day's package and write one synthesis across it, organised by what the day was about rather than by what arrived. | 按需 | starter |
| `data-brief` | data-brief | Use when someone hands you a table — csv, xlsx, a folder of sheets — and asks what it says (看数据, 分析这个表, 数据简报). | 按需 | starter |
| `deep-research` | deep-research | Structured deep research workflow with human-in-the-loop control. | 按需 | hub |
| `diagnose` | diagnose | Disciplined diagnosis loop for hard bugs and performance regressions. | 按需 | hub |
| `dingtalk` | dingtalk | Use when someone asks you to create a DingTalk (钉钉) document or put an event on their 钉钉日程 through the connected DingTalk app. | 按需 | starter |
| `draw-a-diagram` | draw-a-diagram | Use when an answer is about parts and how they connect (architecture, flow, sequence, 架构, 流程图, 画个图). | 按需 | starter |
| `engine-check` | engine-check | Install a coding engine (opencode, pi, Claude Code or MiniMax Code) into this box on request and prove the delegation path end to end — the install, a real delegated task through the host's model relay, a permission prompt that reaches the person, and a resumed thread. | 按需 | hub |
| `errands` | errands | Open before you book, buy, order or apply on someone's behalf — flights, stays, restaurant tables or picks, food delivery, rides, shopping, job applications. | 按需 | hub |
| `export-template` | export-template | Share a skill with the organisation, get a review link, or export this bot with PackTemplate. | 按需 | starter |
| `feishu` | feishu | Use when someone asks you to put work into Feishu (飞书) or read it there — write a 飞书文档, add or update rows in a 多维表格, put an event on the 飞书日程, create or finish a 飞书任务 — or to read a Feishu document. | 按需 | starter |
| `forget` | forget | Use when someone asks you to forget something, delete what you know about something, or stop keeping it (忘掉, 删掉关于…的记录, 别再记着, forget that). | 按需 | starter |
| `fullstack-dev` | fullstack-dev | Full-stack backend architecture and frontend-backend integration guide. | 按需 | hub |
| `gmail` | gmail | Use when someone asks about their email in Gmail — find, read, summarise, draft, reply, send, label, archive or clean up (邮件, 邮箱, 回复这封, 发邮件, 收件箱). | 按需 | starter |
| `goals` | goals | Use when someone states something they want to achieve over weeks or months, or asks how a goal is going (我想三个月减 5 斤, 这个季度要把 X 做起来, 帮我盯着, how am I doing on). | 按需 | starter |
| `google-calendar` | google-calendar | Use when someone asks about their schedule in Google Calendar — what's on, when they're free, add, move or cancel an event, invite people (日程, 日历, 约个会, 有空吗, 改时间). | 按需 | starter |
| `grill-me` | grill-me | Interview the user relentlessly about a plan or design until reaching shared understanding, resolving each branch of the decision tree. | 按需 | hub |
| `humanizer` | humanizer | Remove signs of AI-generated writing from text. | 按需 | hub |
| `involute-inbox` | involute-inbox | Answer the questions people put to you on Involute work items. | 按需 | hub |
| `khazix-writer` | khazix-writer | 数字生命卡兹克（Khazix）的公众号长文写作skill。 | 按需 | hub |
| `linear` | linear | Use when someone asks about Linear — find, read, create or update issues, projects or cycles, or comment (Linear 工单, 建个 issue, 看看 Linear). | 按需 | starter |
| `market-researcher` | market-researcher | Market research specialist focused on comprehensive market analysis, consumer behavior insights, and market opportunity identification. | 按需 | hub |
| `marketing-skills` | marketing-skills | TL;DR: 23 marketing playbooks (CRO, SEO, copy, analytics, experiments, pricing, launches, ads, social). | 按需 | hub |
| `minimax-xlsx` | minimax-xlsx | Open, create, read, analyze, edit, or validate Excel/spreadsheet files (.xlsx, .xlsm, .csv, .tsv). Use when the user asks to create, build, modify, analyze, read, validate, or format any Excel spreadsheet, financial model, pivot table, or tabular data file. | 按需 | hub |
| `morning-summary` | morning-summary | Summarise yesterday's work directory changes into one morning note. | 按需 | starter |
| `notion` | notion | Use when someone asks you to find, read, create or update pages or databases in Notion (Notion 页面, 写到 Notion, Notion 数据库). | 按需 | starter |
| `ops-duty` | ops-duty | Run an operational queue, take a shift handover, handle a request in a shared conversation, or follow up on unfinished work. | 按需 | starter |
| `research-brief` | research-brief | Use when someone asks you to research or look into a topic (调研, 研究一下, 查一下) and wants a written, sourced brief. | 按需 | starter |
| `routines-and-skills` | routines-and-skills | Use when a request recurs or is time-based ("every Monday", "remind me", "tell me when X is said"), when changing, pausing or removing a routine, or when saving or editing a reusable skill. | 按需 | hub |
| `sense-and-propose` | sense-and-propose | Look around on a schedule and put what needs attention on the board as proposals — a todo, a problem, an opportunity, a decision — each with its source and evidence; a person commits what is worth doing. | 按需 | starter |
| `short-video-script` | short-video-script | Use when someone asks for a short-video or voice-over script (短视频脚本, 口播, 抖音, 视频号, Reels). | 按需 | starter |
| `site-playbooks` | site-playbooks | Use before shopping, tracking or booking on: Airbnb BestBuy Costco Craigslist DoorDash eBay Etsy Expedia FB-Marketplace FedEx GoogleFlights Instacart LinkedIn Luma OpenTable Realtor Resy Southwest Target United UPS USPS. | 按需 | hub |
| `skill-authoring` | skill-authoring | Use when you are about to write or rewrite a skill or a routine — a SKILL.md someone will reuse, a schedule, a listener, or a process that has to stay up (写个 skill, 把这个做成例程, 保存成技能, 重启后还要在). | 按需 | starter |
| `slack` | slack | Use when someone asks about Slack — catch up on a channel or thread, search, post, reply or react (Slack 频道, 在 Slack 上发, 看看 Slack 里说了什么). | 按需 | starter |
| `study-a-corpus` | study-a-corpus | Use when you are handed a large body of documents — a dataroom, an archive, a folder of reports (资料库, 一堆文件, 先通读) — and will be asked about it again and again. | 按需 | starter |
| `tidy-downloads` | tidy-downloads | Use when someone asks to tidy, clean up or organise their Downloads folder (整理下载, Downloads 太乱了). | 按需 | starter |
| `wechat-longform` | wechat-longform | Use when someone asks for a WeChat official-account article or any long-form article (公众号文章, 长文, 推文). | 按需 | starter |
| `weekly-retro` | weekly-retro | Use when someone asks for a weekly retro, review or recap of the last seven days (周报, 这周的复盘, weekly review). | 按需 | starter |
| `wide-research` | wide-research | Use when the same research has to be done for many items at once — a list of companies, products, papers, people or URLs to look into one by one and compare (逐个调研, 这 20 家公司各查一下, 批量对比). | 按需 | starter |
| `xiaohongshu-note` | xiaohongshu-note | Draft Xiaohongshu notes — title, cover line, body, variants — without fake first-hand claims. | 按需 | starter |
