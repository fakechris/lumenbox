<!-- doc: reference-templates.zh
     title: 参考：模板货架
     family: manual
     status: current
     covers: reference-templates
     updated: generated
     generated: true
-->
# 参考：模板货架

[English](reference-templates.md) · 中文。本页由 `scripts/docs-reference.mjs` 生成，来源：`shelfTemplates()`、`CATALOG_EXPERTS`、`CATALOG_CREWS` 和 `CATALOG_CONNECTORS`（src/host/catalog.ts）。
本页与来源不一致时 `npm test` 会失败；改来源，然后运行 `node scripts/docs-reference.mjs --write`。

## 模板

1 个内置模板（src/host/catalog-data/templates）：每个都是一个完整可用的智能体——人设、记忆、skill、例行任务、连接器。移植来的旧模板在 `legacy/` 里，不在列表中，仍可按路径导入。

| slug | 名称 | 标题 | skill | 例行任务 | 连接器 | 记忆 |
|---|---|---|---|---|---|---|
| `daily-brief` | 每日简报 | 按你选的主题，每天一份简报 | 1 | 1 | — | 4 |

## 目录里的智能体

| slug | 领域 | 名称 | 标题 | 简介 | 工具 | skill |
|---|---|---|---|---|---|---|
| `designer` | engineering | 设计 | 组队者 | Interviews you, proposes a small team with clear lanes, creates it on your yes, then stays quiet. | team | grill-me, deep-research |
| `lin` | engineering | Lin | 工程师 | Writes and verifies code; small changes by hand, large ones through a coding engine. | code | diagnose, fullstack-dev, grill-me, code-review |
| `heng` | engineering | Heng | 审查 | Reviews a change for correctness and security; writes the review, does not rewrite the repo. | 21 tools | code-review, diagnose, fullstack-dev |
| `mo` | product | Mo | 产品 | Turns a vague wish into a spec someone can build; does not implement it. | 23 tools | grill-me, market-researcher, deep-research |
| `jian` | media | Jian | 主笔 | Long-form writing a person will finish: articles, briefs, explainers. | web | khazix-writer, humanizer, wechat-longform |
| `he` | media | He | 种草 | Xiaohongshu-shaped notes: title, cover line, body, a few variants. | web | xiaohongshu-note, marketing-skills, humanizer, content-repurposer |
| `jing` | media | Jing | 编剧 | Spoken short-video scripts: hook, body, ask. Not footage. | desk | short-video-script, content-repurposer, humanizer |
| `xi` | data | Xi | 分析师 | Turns a table into sentences a person can act on, with sources on every number. | web | data-brief, minimax-xlsx, deep-research, market-researcher |

## 小队

| slug | 领域 | 名称 | 简介 | 智能体 |
|---|---|---|---|---|
| `ship` | engineering | 研发团队 | Product specifies, engineering builds, review is a different person. | mo, lin, heng |
| `media-desk` | media | 内容团队 | One source, three forms: long article, Xiaohongshu note, short-video script. | jian, he, jing |

## 连接器

| slug | 名称 | 简介 | 在这里怎么存在 |
|---|---|---|---|
| `feishu` | 飞书 | The Feishu channel, plus reading cloud docs. | A configured Feishu bot receives and sends in groups. ReadFeishuDoc reads docx and wiki; sheets and bitables are not writable from here yet. Not a full office suite. |
| `dingtalk` | 钉钉 | The DingTalk channel. | A configured DingTalk bot receives and sends. Same shape as Feishu: a channel, not a CLI for every DingTalk product. |
| `browser` | 浏览器 | The box browser: open, click, read. | browser_* tools on the agent's desktop. No separate vendor login store; sites that need an account have to be signed in on that display. |
| `mcp` | MCP | External services attached as tools. | Named in config mcpServers. Unconfigured means none — the catalog does not invent GitHub, Notion or 1688. Adding a server is an operator act, not a specialist's. |
