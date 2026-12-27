<p align="center">
  <img src="assets/app-icon/png/lumenbox-256.png" width="88" alt="LumenBox">
</p>

<h1 align="center">LumenBox</h1>

<p align="center"><strong>可自托管的 AI 智能体工作平台，支持个人在 Mac 上使用，也支持企业统一部署。</strong></p>

<p align="center">
  <a href="https://github.com/fakechris/lumenbox/releases/latest"><img src="https://img.shields.io/github/v/release/fakechris/lumenbox" alt="最新版本"></a>
  <a href="https://github.com/fakechris/lumenbox/actions/workflows/ci.yml"><img src="https://github.com/fakechris/lumenbox/actions/workflows/ci.yml/badge.svg?branch=main" alt="主分支持续集成"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0-blue" alt="GPL-3.0"></a>
</p>

<p align="center">
  <a href="README.md">English</a> · 简体中文 ·
  <a href="https://github.com/fakechris/lumenbox/releases/latest">下载 Mac 版</a> ·
  <a href="https://github.com/fakechris/lumenbox-ios">iOS 客户端</a> ·
  <a href="https://github.com/fakechris/lumenbox-android">Android 客户端</a> ·
  <a href="#组织版">组织版</a> ·
  <a href="docs/manual/README.zh.md">使用手册</a> ·
  <a href="docs/113-system-overview.md">系统架构</a>
</p>

LumenBox 让智能体在你掌控的基础设施上使用 Linux 桌面、浏览器和命令行。你可以从应用或聊天群里交办工作，查看智能体生成的文件和执行记录，也可以随时接管桌面，亲自完成需要你操作的步骤。

个人用户可以[在 Mac 上开始使用](#快速开始)，自行选择模型服务商。企业可以[部署组织版](#组织版)，让成员用各自的账号登录，共享团队技能，统一管理权限、用量和审计记录。

![LumenBox 工作区里，智能体根据委托生成分地区订单对比简报。图中为演示数据。](assets/screens/workspace-zh.png)

## 核心能力

| 场景 | 可以做什么 |
| --- | --- |
| [多智能体协作](docs/manual/tasks-and-records.zh.md) | 把工作交给一位智能体，由它协调同事。你可以在主对话旁查看子任务，核对交付物，提出修改意见。 |
| [桌面操作与接管](docs/manual/box.zh.md) | 实时查看智能体如何操作浏览器。遇到登录或需要示范的步骤，接管鼠标和键盘，处理完再交还。 |
| [定时与事件触发](docs/manual/automations.zh.md) | 按计划生成简报，或由 Webhook 和匹配的消息触发任务。每次运行都可以单独打开，查看结果。 |
| [技能与记忆](docs/manual/skills.zh.md) | 把团队反复使用的流程整理成技能，把事实及其来源保存在可查看、可编辑的[记忆](docs/manual/memory.zh.md)里。 |
| [接入已有工具](docs/manual/channels.zh.md) | 在飞书、钉钉或 Telegram 中联系智能体，也可以通过 [MCP](docs/33-mcp-face.md) 从编程助手派发工作、取回结果。 |

## 组织版

企业可以在自己的服务器上部署 LumenBox。成员通过统一的组织地址登录，在个人沙盒里处理各自的工作，也可以加入共享沙盒协作。**管理员身份本身不授予查看成员个人桌面、对话、文件或记忆的权限。**

管理员可以从组织管理控制台 `/admin` 查看资源和工作状态，管理成员从入职到离职的权限变化。

| 管理范围 | 支持的操作 |
| --- | --- |
| 成员与权限 | 发出邀请，或从已接入的通讯录激活成员。分配角色、委派管理职责、撤销登录会话。 |
| 组织资产 | 管理模型服务商，查看沙盒归属，设置沙盒配额，将已发布的组织技能同步到成员沙盒。 |
| 运行与审计 | 查看智能体和定时任务的运行情况，分别处理“暂停后续触发”和“停止本次执行”。按条件筛选、导出审计记录。 |
| 用量与预算 | 按模型、智能体或工作项查看用量，按组织、部门或个人设置每日 Token 预算。 |
| 离职与交接 | 移除成员前预览受影响的沙盒、智能体和定时任务。可指定接收人或保留待交接，跟踪移交与登录状态清理进度。第三方密钥需另行核对和撤销。 |

每日预算**默认关闭**。启用后可选择仅提醒，或在预算耗尽后拒绝下一次模型调用。用量包含缓存 Token，按服务器所在时区的自然日统计。

![组织管理控制台中的用量与预算，展示组织和成员的额度与处理方式。图中为演示数据。](assets/screens/budgets-zh.png)

[企业 IT 试点指南](docs/125-enterprise-user-guide.md) · [成员接入](docs/109-organisation-onboarding.md) · [权限与审计](docs/111-organisation-administration.md) · [Kubernetes 部署](deploy/kubernetes/README.md)

## 设计原则

**模型越强，系统越应该少干预它怎么做。任务越重要，交付时越要说清楚凭什么算做完。**

人定义结果和授权范围，智能体选择方法、工具和协作者。LumenBox 在使用资源时检查权限，保留核验结果和恢复工作所需的记录。

以图中的订单周报为例，智能体可以沿用上周的统计方法。如果你要求每期发出前都要审阅，上周的批准就只对上周那份报告有效。如果发送时断网，已保存的文件只能证明报告写好了。再次发送前，还要核对群里是否已经收到。

[LumenBox 的设计](docs/89-thesis.zh.md) · [设计哲学与评审指南](docs/132-design-principles.md) · [沙盒权限](docs/130-box-authority.md)

## 快速开始

### macOS

1. 从[最新发布页](https://github.com/fakechris/lumenbox/releases/latest)下载 **Apple 芯片 Mac** 适用的 arm64 DMG 和 `SHA256SUMS`。校验文件后，把 LumenBox 拖入应用程序。公开安装包采用临时签名，尚未经过 Apple 公证。首次打开受阻时，请看[安装说明](docs/124-personal-onboarding.md)。
2. 首次启动选择 **个人的机器**，在 **设置 → 模型** 中选择服务商并填入 API 密钥。
3. 使用 [Docker Desktop](https://www.docker.com/products/docker-desktop/) 或 [OrbStack](https://orbstack.dev/) 启动沙盒，也可以[接入已有的机器](docs/37-onboarding.md#3-getting-a-sandbox)。
4. 让智能体创建包含三笔订单的 CSV 文件，数量分别为 12、18、25，再从保存的文件中计算总数。从 **文件** 下载表格，核对总数是否为 **55**。

### 从源码运行

准备 Git 和 Node.js 22.18 或更高版本，构建命令行工具并查看可用命令。

```sh
git clone https://github.com/fakechris/lumenbox.git
cd lumenbox
OPENUI_TELEMETRY_DISABLED=1 npm ci
npm run build
node dist/cli.js --help
```

已安装命令行工具的用户可直接运行 `lumenbox --help`。配置、远程沙盒和兼容性说明见[运维手册](docs/38-operators-guide.md)。

## 数据与安全

你可以选择服务和沙盒部署在哪里。调用模型时，配置的模型服务商会收到本次推理所需的上下文，其中可能包含对话、记忆和工具返回的内容。同一沙盒内的不同桌面可能共享文件和进程。需要隔离访问权限的工作，请使用独立沙盒。

[威胁模型](THREAT_MODEL.md) · [私下报告安全问题](SECURITY.md)

## 参与贡献与许可证

此页介绍 `main` 分支。已安装版本支持哪些功能，请查看[版本说明](docs/releases/)。欢迎提交 Issue 和 PR，请写清楚原始委托、预期结果和实际核验情况。[设计文档索引](docs/INDEX.md)记录了产品和实现上的取舍。

LumenBox 采用 [GPL-3.0](LICENSE) 许可证。随应用分发的依赖保留各自的许可证，包括 markdown-it（MIT）、@a2ui/web_core 和 @a2ui/lit（Apache-2.0），以及 lit（BSD-3-Clause）。
