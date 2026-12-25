<!-- doc: skills.zh
     title: Skill
     family: manual
     status: current
     covers: skill
     audience: user
     source-updated: 2026-12-18
     updated: 2026-12-18
-->
# Skill

本页讲智能体会做的事怎样写下来，好让它下次用同样的方法做。

## 这是什么

**skill** 是沙盒里 `/home/box/work/skills/<name>/` 下的一个 `SKILL.md` 文件：写明什么时候适用，以及具体步骤。请求与某个 skill 的描述相符时，智能体就会读这个 skill。智能体摸索出做法后会自己写 skill；每个沙盒一开始也带有一组入门 skill。带有 `schedule:` 或 `trigger:` 的 skill 是例行任务（见 [自动化](automations.zh.md)）。

在组织里，管理员可以把一个 skill 发布给所有人：**组织 skill** 在每个沙盒里都能用，各处相同，在沙盒里只读。

导入的 skill 不等于已安装的 skill：`agentbox skills import` 把每个 skill 变成一份教学草稿，由人来发布。请到 app 顶部的 *教学草稿* 查看。

LumenBox 还为*其他*编程智能体提供一个 skill：`agentbox skill install` 给 Claude Code 或 Codex 装上一个 skill，让它通过 MCP 入口操作 LumenBox。

## 怎么做

### 在 app 里

- **查看 skill：** 在聊天框开头输入 `/`。菜单会列出这个智能体所在沙盒里的 skill；选中一个，聊天框里就会写好 "Use the … skill."，由你发送。
- **审阅导入的 skill：** 点 app 顶部的 *教学草稿*。
- **把一个 skill 发布给整个组织**（管理员）：设置 → 团队 → *组织 skill* → *发布或更新一个 skill*。选择本机上的 skill 文件夹、模板文件里的 skill，或你能进入的某个沙盒里的 skill，然后点 *发布*。发布一个已有的名字就是一个新版本。*撤下* 会把它从所有沙盒移除。勾选 *必需*，则沙盒里有同名 skill 时也用组织的这一个。
- **把你的 skill 提交给组织：** 设置 → 我的 → *把我的 skill 提交给组织*：选一个沙盒和其中的 skill，点 *提交*。管理员在 设置 → 团队 → *组织 skill* 里看到它的全部文件，批准（随即发布给所有人）或写明理由拒绝；结果在同一页能看到。

### 在聊天里

想只分享做法，可以说“把周报技能分享给组织，先给我看要提交的文件”。智能体会准备一份独立草稿。打开预览，逐个检查正文、示例和脚本中的姓名、账号、目标及文件路径。发现问题就让智能体修改草稿，重新预览。确认后点 *提交*。直接从沙盒选择技能提交会带上原文件。

提交后，把 *管理员审阅链接* 交给组织管理员。链接只定位这一份提报，不授予审阅权限。管理员也可以在 *设置 → 团队 → 组织 skill* 展开提报。要请自己的智能体复核，连接个人沙盒，选择智能体，点 *准备复核草稿*。文件会作为附件上传到所选沙盒。检查后再发送。审阅意见供管理员决定是否批准，管理员也可以直接阅读文件。

批准后，管理员可以从组织技能库复制 *组织技能链接*，提报人也可以从 *设置 → 我的* 复制。组织成员打开链接，选择已有智能体，点 *在对话里配置*。检查并发送草稿，按引导选择自己的账号、登录并试用。要定时运行或自动投递，请分别说明时间、时区和目标。分享的日程只是建议。若内容已更新或已撤下，向提报人核对当前版本。

聊天里没有 skill 命令。直接提出要做的事；智能体会用描述相符的那个 skill。要新建 skill，等智能体做完这件事后，请它把做法写下来。智能体写 skill 时会先读入门 skill `skill-authoring`（文件 → `skills/skill-authoring`）。重启或镜像升级之后仍要保持运行的进程，也写在那里，用 `on_boot:` 和 `daemon:`。

### 在命令行里

```
agentbox skills import <dir> [--agent <name>]           # 每个 skill 变成一份教学草稿
agentbox skills improve <skill-dir> --material <dir>    # 根据示例提出改进版本
agentbox skill install [--claude] [--codex]             # 给 Claude Code / Codex 用的 LumenBox skill
```

`skill install` 把 skill 复制到 `~/.claude/skills/lumenbox/`（Claude Code，默认）或 `~/.codex/skills/lumenbox/`（Codex），并打印需要添加的 MCP 配置行。它从不修改那个客户端的配置。这一行需要一个 token：设置 → 我的 → *你的 MCP token* → *签发*。app 必须正在运行。

## 在哪里看结果

- 聊天框里的 `/` 菜单。
- 智能体的 *文件* 标签页，`skills/` 下面。
- 设置 → 团队 → *组织 skill*：每个 skill 的版本、谁在什么时候发布、多少个沙盒已是最新，并按名字列出落后、未连接或在沙盒里被改动过的沙盒（改动会被覆盖）。
- 参考页 [自带的 skill](reference-skills.zh.md)：列出每个入门 skill，由代码生成。

## 限制

- 一个 skill 只在一个沙盒里。其他沙盒的智能体看不到它，除非管理员把它发布为组织 skill。
- 组织 skill 不能带密码或 key，也不能带定时或触发；这样的发布会被拒绝并说明原因。没连接的沙盒在重新连上时拿到它。
- skill 可以写明要安装什么、需要哪个登录。组织要求的这类 skill，会在你第一次对话时由智能体装好，并给你链接或验证码让你自己登录；它不会索要你的密码，也只提一次。
- 文件读不出来或内容有问题的 skill 不会加载。技能页会列出它的名字，说明是哪一种情况、该怎么处理；文件能读到以后会自动恢复。
- 只有没人改过的入门 skill 才会随新版本更新。
- MCP token 只显示一次。签发时就复制下来；撤销后立即失效。

## 接下来

- [自动化](automations.zh.md)：会自己运行的 skill。
- [模板](templates.zh.md)：skill 随保存的智能体一起带走。
- [记忆](memory.zh.md)：事实，与做事方法不同。
