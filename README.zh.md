<p align="center">
  <img src="assets/app-icon/png/lumenbox-256.png" width="88" alt="LumenBox">
</p>

<h1 align="center">LumenBox</h1>

<p align="center">
  让 AI 团队在你掌控的环境里工作，交付你能核实的结果。
</p>

<p align="center">
  <a href="README.md">English</a> · 简体中文 ·
  <a href="https://github.com/fakechris/lumenbox/releases/latest">下载 Mac 版</a> ·
  <a href="docs/124-personal-onboarding.md">个人版上手指南</a> ·
  <a href="docs/manual/README.zh.md">使用手册</a>
</p>

LumenBox 让你在本机或自己的服务器上运行一支 AI 团队。你可以从 Mac 上的一个智能体开始，给它一个带桌面、浏览器和命令行的 Linux 沙盒，让它查资料、写程序、处理文件。它可以找其他智能体帮忙，按时执行例行工作，遇到需要你决定的事，回到原来的对话里问你。

**我们希望，你把一件事交出去，就能放心去忙别的。** 回来时，你能看清已经做成了什么，哪一步还在等你，工作中断后从哪里接着做。

## 拿每周五的订单简报来说

> 每周五，把本周订单和上周比一遍，挑出变化最大的三项，写成一页简报。每个数字都要能查到原始表格。先给我看过，再发到团队群。

你知道周五要拿到什么。至于怎么做，可以留给智能体判断。

- **交给谁，谁就负责回话。** 它可以写脚本对比两张表，也可以请另一位智能体复核异常数字。想知道复核进展，点开右侧的子任务就能看，主对话留在原处。
- **需要你决定时，把选择说清楚。** 假如一个地区的订单表还没到，其他地区可以先算完。此时值得问你的是，等数据齐了再发，还是先发一版并注明缺口？
- **拿到简报，你能自己核对。** 点开原表查数字，有问题就把修改意见发回去。假如你同意发送，但发到一半断了网，下一步应该先查群里有没有收到，避免大家收到两份。

写好简报、发出消息、确认送达，是三件不同的事。我们希望智能体能告诉你，每一步有什么证据，还有什么没法确认。

到了下周五，哪些事可以沿用？团队可以把“怎样算一笔已完成订单”记进[共享记忆](docs/manual/memory.zh.md)，把对比表格的步骤整理成[技能](docs/manual/skills.zh.md)。这周的发送许可只对这份简报有效。下周的草稿依然要先交给你过目。

## 我们怎样分工

| 谁 | 负责什么 |
| --- | --- |
| 你 | 定目标，给资源，保留重要决定，必要时叫停。 |
| 智能体 | 选方法、用工具、找同事协作。遇到阻碍，判断能不能换条路继续。 |
| LumenBox | 在使用资源时检查权限，记录实际发生的事，保留核对结果和恢复工作所需的依据。 |

**模型越强，系统越应该少干预它怎么做。任务越重要，交付时越要说清楚凭什么算做完。** 这条原则决定了哪些事由系统保证，哪些事留给智能体判断。

- **给自主权，也划清边界。** 你选择智能体使用的沙盒和账号。同一个沙盒里的不同桌面仍可能共享文件和进程。需要隔离访问权限时，请分开使用沙盒。
- **人随时能接手，也能把工作交回去。** 你可以看智能体的桌面，接管鼠标和键盘，亲自完成某一步，再交还控制权。比如，你亲自完成登录，再让智能体继续导出数据。
- **验收时回到最初的委托。** 工具调用能说明智能体做过哪些尝试。要看事情办成没有，还得对照原始要求检查[交付物和工作记录](docs/manual/tasks-and-records.zh.md)。结果不明的操作，先核实，再决定要不要重做。

进一步阅读 [LumenBox 的设计](docs/89-thesis.zh.md) 和 [设计哲学与评审指南](docs/132-design-principles.md)。

## 第一次使用

在本机运行桌面版，需要一台 **Apple 芯片 Mac**、一个模型服务的 API 密钥，以及 [Docker Desktop](https://www.docker.com/products/docker-desktop/) 或 [OrbStack](https://orbstack.dev/)。

1. 从[最新发布页](https://github.com/fakechris/lumenbox/releases/latest)下载 arm64 DMG 和 `SHA256SUMS`。核对下载文件后，把 LumenBox 拖入应用程序。公开安装包采用临时签名，尚未经过 Apple 公证。首次打开受阻时，请看[安装说明](docs/124-personal-onboarding.md)。
2. 首次启动选择 **个人的机器**。打开 **设置 → 模型**，选择服务商并填入密钥。
3. 启动沙盒。首次启动会下载 Linux 镜像。你也可以[接入已有的机器](docs/37-onboarding.md#3-getting-a-sandbox)。
4. 试着把下面这件事交给智能体，再到 **文件** 里打开它交付的表格，自己算一遍。

> 建一个 orders.csv，写入三笔订单，数量分别是 12、18 和 25。保存后从文件里读出数据，算出总数，把文件和结果一起交给我。

总数应该是 **55**。熟悉这次交付后，可以试着[设置定时任务](docs/manual/automations.zh.md)。

**哪些数据会离开你的机器？** 你可以选择在哪里运行 LumenBox 和沙盒。调用模型时，配置的模型服务商会收到这次请求所需的上下文，其中可能包含对话、调取的[记忆](docs/manual/memory.zh.md)和工具返回的内容。接入工作账号前，请先核对智能体能访问什么。

## 命令行

安装命令行工具后，运行 `lumenbox --help` 查看可用命令。
如果从源码运行，装好依赖后可以使用 `npm run lumenbox -- --help`。
安装和兼容性说明见[运维手册](docs/38-operators-guide.md)。

## 从这里继续

| 想做什么 | 去哪里看 |
| --- | --- |
| 从飞书、钉钉或 Telegram 交办工作 | [接入聊天应用](docs/37-onboarding.md#5-talking-to-it-from-a-chat-app) |
| 让编程助手把工作交给智能体 | [通过 MCP 连接](docs/33-mcp-face.md) |
| 选择智能体在哪台机器上工作 | [沙盒与桌面](docs/manual/box.zh.md) |
| 部署组织版，供团队共同使用 | [企业 IT 指南](docs/125-enterprise-user-guide.md) · [运维手册](docs/38-operators-guide.md) · [Kubernetes](deploy/kubernetes/README.md) |
| 了解实现和权限边界 | [架构](docs/113-system-overview.md) · [沙盒权限](docs/130-box-authority.md) · [安全说明](docs/10-security-backlog.md) |

## 项目状态

LumenBox 仍在持续开发，支持中文和英文。桌面安装包面向 Apple 芯片 Mac，Linux 沙盒镜像支持 arm64 和 amd64。此页介绍 `main` 分支，已发布的功能请看[版本说明](docs/releases/)。

欢迎提交 Issue 和 PR。建议从一件真实的委托说起，写清楚你期待的结果、实际看到了什么，以及能核实到哪一步。[设计文档索引](docs/INDEX.md)记录了现有功能背后的取舍。

## 许可证

GPL-3.0。

随应用分发的依赖保留各自的许可证，包括 markdown-it（MIT）、@a2ui/web_core 和 @a2ui/lit（Apache-2.0），以及 lit（BSD-3-Clause）。
