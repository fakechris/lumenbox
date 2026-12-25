<!-- doc: 79-genui
     title: ShowUI：agent 用 A2UI 组装卡片，网页渲染，飞书/钉钉降级
     family: decision
     status: current
     updated: 2026-12-25
-->
# 79. ShowUI：agent 用 A2UI 组装卡片，网页渲染，飞书/钉钉降级

INV-1269。来源：2026-10-18 的 GenUI 框架调研（研究正文留在本地 research/，不入库）。

## 1. 问题

面向人的卡片只有三种，而且每种都是一个工具：`AskUser`、`AskSecret`、`HandOverDesktop`
（`src/host/tools.ts` 的 `PERSON_FACING_TOOLS`）。它们的外观写死在 `app-html.ts` 的六类聊天项里
（[41](41-chat-grammar.md)），飞书再各画一张卡。agent 想给人看一张对比表、一组带说明的选项、
一个有几个字段的小表单，只能退回 Markdown——网页上勉强能看，飞书里就是一段字。

每多一种卡片就多一个工具、三处渲染、一条回路。这条路不能再走。

## 2. 决定

**一个工具 `ShowUI`，输入是 A2UI v0.9 的组件列表，宿主只认一个小目录。** 三端共用同一份
JSON：网页用 `@a2ui/lit` 的 `<a2ui-surface>` 渲染；飞书把目录子集翻译成互动卡片；钉钉和
Telegram 退化为文本。人的操作以 A2UI 的 `action` 回到 agent，走和 `AskUser` 回答相同的路：一条
新的用户消息。

选 A2UI 的理由（调研结论）：声明式 JSON、组件来自宿主白名单、官方 Lit 渲染器不依赖
React、Apache-2.0 与 GPL-3.0 相容。不选的：React 系 SDK（前端是 vanilla JS）、自由 HTML
（无法降级成卡片、要开 iframe 沙箱）、AG-UI（只是事件信封，我们已有）。MCP Apps 的
`ui://` 另立条目，不在本文。

## 3. 目录

`src/host/show-ui.ts` 从 `@a2ui/web_core` 的 `BASIC_COMPONENTS` 里取十个，组成
`https://lumenbox.dev/a2ui/catalog.json`（协议 v0.9）：

| 组件 | 网页 | 飞书 | 文本 |
|---|---|---|---|
| `Text`（variant h1–h5/body/caption） | 原样 | `div` + `lark_md`，h 变粗 | 一行 |
| `Divider` | 原样 | `hr` | `---` |
| `Column` / `Row` / `List` / `Card` | 原样 | 按顺序展开为元素序列（Row 也竖排） | 按顺序 |
| `Button`（action.event） | 原样 | `button`，value 带 `surfaceId` + `action` | `/act <surfaceId> <name>` |
| `ChoicePicker` | 原样 | 每个选项一个 `button`（mutuallyExclusive）；多选退化为文本 | 列出选项 |
| `CheckBox` | 原样 | 文本 `[ ] label` | 同 |
| `TextField` | 原样 | 文本："在聊天里回复" | 同 |

不在目录里：`Image`、`Icon`、`Video`、`AudioPlayer`、`Tabs`、`Modal`、`Slider`、
`DateTimeInput`。前四个会把外部 URL 带进页面；后四个在飞书上没有对应物。
`Action` 只允许 `event`，不允许 `functionCall`——目录里也不注册任何函数。

主机校验用的就是 `MessageProcessor` 加这个目录（`STRICT_VALIDATION`），
网页渲染用同一个目录定义。目录外的组件、未知属性、悬空的子节点引用都在主机侧拒绝，
原因原样回给 agent（"Unknown component type 'Image' …"）。

## 4. 工具

```
ShowUI({
  surface: string,          // agent 自己起的 id；同一个 id 再调一次 = 原地更新
  components: Component[],  // A2UI v0.9 组件，必须含 id 为 "root" 的那个
  data?: object,            // 可选的数据模型，组件用 {"path": "/x"} 绑定
  title?: string            // 卡片标题行；缺省用 agent 的名字
})
ShowUI({ surface, close: true })   // 删除
```

主机把它包成 A2UI 消息：首次是 `createSurface` + `updateComponents`（+ `updateDataModel`），
再次只有 `updateComponents`（+ `updateDataModel`），`close` 是 `deleteSurface`。
对外传的、落盘的都是这串消息，工具输入只是给模型的省字写法。

工具结果："Shown in the app" 或 "Shown in Feishu"。**和 `AskUser` 不同，轮次不结束**：
agent 可以接着说话；人的点击会以新消息到达。连问两次的预算规则（`consecutiveQuestions`）
不适用。

`ShowUI` 加入 `PERSON_FACING_TOOLS`（没人在场时不提供）、`DESK_TOOLS`、`ALL_TOOLS`、
`TEMPLATE_SETUP_TOOLS`，`side-effects` 为 `self`，活动短语 "showing you a card / 给你看一张卡"。
fork 的子 agent 不拿这个工具，和另外三个一样。

**给模型的说明从目录生成**（`src/host/show-ui-guide.ts`，2026-12-24）。原来是手写的一整段，和目录对不上了：
`ChoicePicker`、`CheckBox`、`Slider`、`DateTimeInput`、`Tabs`、`Modal`、`Icon` 都没写必填的属性，照着写会被拒绝一次；
`patch` 写在说明里，工具却没有把它交给宿主。现在组件名、属性、哪些可以省、枚举的取值、函数和它的参数与返回类型，
都从 `showUiCatalog()` 读，就是 `compileSurface` 校验用的那一份；schema 说不出的（一个属性是做什么用的）才手写一小句。

- 说明每一轮都要付费，所以不是目录里有的都写。不写的按名字列在 `LEFT_OUT` 里，附原因。目录里多出来的东西，
  两边都没有列，`show-ui-guide.test.ts` 就失败：写进去还是不写，由加它的人决定。
- 绑定的列表（`Progress.steps`、`Chart.points`、`KeyValue.items`）校验时只看到路径，它们每一项的形状定义在
  `show-ui-components.ts` 的 `SHOW_UI_ITEMS`，网页元素和说明用同一份。
- 测试读的是模型读到的文字：只按必填项写，能画；少一项，被拒绝；每个可选属性、每个枚举值、每个函数、每个例子都过一遍校验。
- `TaskProgress` 组件没有写进说明：它从加进来（INV-1787）起就没有告诉过模型。要不要用它，另外决定。

## 5. 回路

A2UI 的 `action` 载荷是 `{name, surfaceId, sourceComponentId, timestamp, context}`。
无论来自网页还是飞书，都变成一条用户消息：

```
[Action "pick" on card s1: {"choice":"a"}]
```

网页：`<a2ui-surface>` 的 actionHandler → `POST /api/prompt`，文本如上。
飞书：按钮 value `{surfaceId, action, context}` → `card.action.trigger` → `messageHandler`，
文本如上，经 `/act` 续接解析。
`TextField`/`CheckBox` 的值只在网页上有：按钮的 `context` 用 A2UI 自己的绑定取值
（`"context": {"name": {"path": "/name"}}`），渲染器在派发时解析，所以表单的值随按钮一起回去。
这是规范原生的做法，不另造一条"把整个数据模型附上"的路。

**聊天里每次调用都再发一张卡，旧的还留在上面，按钮也还能按。** 只认 surface id 分不出按的是哪一张：同一个 id 后来给别的工作
用了，旧卡片的按钮就会作用到新的工作上。所以每次画都有自己的编号（`SurfaceRecord.draw`，`src/web/show-ui-door.ts`），
写进那张卡的按钮，按下时和 ledger 里当前的编号对（`surface-action.ts`）。对不上就不执行，并在聊天里说明，请人按最新的一张。
同一件工作里更新过的卡片也一样：对"100 元"按的同意，不算对"200 元"的同意。代价是卡片刚更新时按下去，要在新的那张上再按一次。
升级之前发出的卡片没有编号，在它下一次重画之前照旧可以按。工作已经结束或变了，也同样在聊天里说；原来只写进日志，按的人什么也看不到。
更新的卡片没有发到聊天里时，旧的那张已经不能按了，所以这次调用的结果会告诉 agent 没有送到，让它再发一次（最多等 5 秒的发送结果）。

卡片在聊天里保留已操作状态：最后一次 action 的名字显示在卡片底部（docs/41 §1 的 card 规则）。

## 6. 持久化与重画

`~/.agentbox/surfaces.jsonl`（`SurfaceLedger`）：每行一个 surface 的**最新全量**消息串
（agentId、conversation、surfaceId、messages、at），`deleteSurface` 写一行 `closed`。
网页回放时，`transcript.ts` 从 `ShowUI` 的 `tool_use` 块里重建消息，
不读 ledger；ledger 是给飞书 adapter 在重启后重画、以及 attention 面板用的。

重建与实时用同一套构建（INV-3357，2026-12-21）：`surfaceDrawOf`（`show-ui-catalog.ts`）对每个组件做
`normalizeComponent`、对数据做同样的 `unwrapItems`，`compileSurface` 存下的整卡就是它的结果，有对照测试。
在此之前，重放跳过了规范化：宿主接受过的卡片（Approve 顶层的 `context`、供应商把数组包成 `{"item": [...]}`）
实时画对，页面重读对话后变成校验错误。宿主拒绝过的调用，重放时不画。页面从记录重建失败时保留已经画好的那一版，
不用错误替换它。

**一张卡片是画它的那些调用，按 id 认**（2026-12-25）。原来重放时每个调用单独看：带 `components` 的是一张新的整卡，只带
`data` 或 `patch` 的什么也不是，被漏掉。于是刷新以后卡片退回第一次画的样子；一轮结束重读对话时，重画过的卡片被整张换掉，
人填的内容也没了，和 §12 第一条说的不一致。现在：

- `SurfaceReplay`（`show-ui.ts`）按顺序读一段对话的调用，每个调用给出两样：之后的整卡，和它改了什么。这两样就是当时
  宿主存下的和发出的，用同一套代码算。只移动数据的调用存成一条数据消息，移动多少次，存的都是一张卡。
- 页面收到的（`surface-calls.ts`）：卡片最后出现的地方带上做成它的调用，第一个是整卡，后面的是改动，最多 50 个。它从完整记录里取，
  不受折叠和"只读最近一段"影响。
- 页面每个调用只用一次，不管先从实时事件还是从记录里读到。没有新的就什么都不动。中间漏了一个，才从头重建，并把人填的放回去。
- 人填的是什么：另有一份只收 agent 数据的模型，两份的差别就是人填的。重建时放回到他们看到的最后一个调用之后，
  所以 agent 后来改过的字段以 agent 为准。每一项还记着它是在 agent 的哪个值上填的：漏掉的调用排在那之前，或者记录只给了最后 50 个
  调用时，agent 的值没变才放回去。是不是同一张卡，看画出它的那个调用（`began`）。
- 刷新页面：离开前把人填的存进这个标签页的 `sessionStorage`，按登录的人区分；有遮住输入的字段（`obscured`）的卡片不存，存过以后才变成这样的也不放回去。
- `/api/v1` 里只移动数据的调用现在也是一张 `card`，内容是移动后的整卡，所以手机上看到的也是最新数据。

没有做：经典页面刷新后有最新数据，但不保留人填的内容；关掉标签页或应用后不保留。

## 7. 事件

`PageEvent`（`src/web/page-protocol.ts`，原名 `OutboundEvent`）新增 `{ type: "surface"; agentId; agentName; conversation; surfaceId; messages }`。
带 `agentId`，所以通过 `mayReadScopedEvent`。页面上：同 `surfaceId` 的 item 已存在就
`processMessages` 原地更新，不存在就 `pushItem({kind: "surface"})`。

## 8. vendor

`scripts/build-vendor.mjs` 用 esbuild 把 `src/web/a2ui-entry.ts`（web_core 的 `MessageProcessor`
+ lit 渲染器 + 本目录）打成 `vendor/a2ui.js`（IIFE，约 450 KB / 129 KB gz），**提交入库**，
和 `docker/box/markdown-it.js` 一样是静态文件；`vendorPath("a2ui.js")` 解析它，
`/vendor/a2ui.js` 路由提供，Dockerfile `COPY`。页面在第一张卡片出现时才加载脚本。
版本锁死在 `@a2ui/lit@0.14.0` / `@a2ui/web_core@0.14.0`（A2UI 还在 preview）。
NOTICE 记 Apache-2.0。

## 9. 不做

- MCP Apps / `ui://` iframe：另立条目。
- 自由 HTML、图片、外链：不进目录。（自由 HTML 现在不做，以后的条件见 §12 第 3 条。）
- 钉钉互动卡片：没有现成模板，先文本；需要时按 `dingtalk-card-ops` 另建模板。
- 流式局部更新（agent 一边想一边改卡片）：工具是整次调用，每次全量 `updateComponents`；
  A2UI 本身支持增量，等有用例再开。
- 卡片过期：没有 `AskUser` 那样的 TTL；卡片不等人，人不点也没事。

## 10. 验收

见 INV-1269 的 acceptance/verification：主机校验测试、surface 状态机、网页挂载与更新、
飞书 fixture、scenario（fake engine 调 ShowUI → 点按钮 → 下一轮收到 action）、
`npm test`/`npm run check`/`release:check`，真实 box 里网页点一次、飞书点一次。

## 11. 第二阶段（INV-1280，2026-10-19）：网页端是交互面，飞书停在摘要卡

第一层把回路和校验走通后，Chris 的判断：飞书/钉钉只能装"标题 + 行 + 按钮"，真正的交互面是
lumenbox 自己的网页，不然意义不大。于是在同一套 A2UI 上，网页端放开：

**lumenbox 自己的目录**（`src/host/show-ui-components.ts` 的 Zod schema，主机校验与页面渲染共用；
元素在 `src/web/a2ui-*.ts`，随 `vendor/a2ui.js` 打包；按 Chris 定的顺序）：

| 组件 | 做什么 | 飞书里 |
|---|---|---|
| `Table` | `columns` + `rows`（绑定或内联），可排序，`selectable` 时选中的行键绑到 `value`，按钮 context 带回 | 表头行 + 前 8 行文字 |
| `Progress` | `steps`[{label, status}] 或 `value` 0–100，agent 用 `data`/`patch` 原地推进 | `[x]`/`[~]`/`[ ]` 清单 |
| `Markdown` | 走页面自己的 markdown-it（html 关） | 前 12 行 |
| `Code` | 代码块带复制，`variant: diff` 上色 | 围栏代码 |
| `Approve` | 允许/拒绝一对，主机补默认事件 `approve`/`reject` | 两个按钮 |
| `Chart` | `points`[{label, value}]，bar/line，纯 SVG | 一行"label value" |
| `FilePreview` | box 内文件：经 `/api/file` 的链接，文本预览前 N 行，图片直接显示；路径限 `/home/box/work` 下，主机拒绝其它 | 路径一行 |

**放开的 basic 目录**：`Tabs`、`Modal`、`Slider`、`DateTimeInput`、`Icon`。`Image` 按 Chris 的决定不开
（外链是 CSP 与隐私面；box 内图片走 `FilePreview`）。

**局部更新**：`ShowUI({surface, data})` 只发 `updateDataModel("/")`；`ShowUI({surface, patch: [{path, value}]})`
按路径改。两者都不重发组件，页面原地更新（实测：Progress 的 `<ol>` 节点不变、Chart 的柱子重算高度）。
主机把编辑追加到 surface 的全量消息后重放校验，坏的编辑在发出前被拒。

**客户端函数**：`SHOW_UI_FUNCTIONS`（`src/host/show-ui-functions.ts`）——`formatString`、`formatNumber`、
`formatDate`、`formatCurrency`、`pluralize`、`and`/`or`/`not` 和校验函数——在页面上作为表达式求值，
主机与页面从同一份清单建目录。`openUrl` 不在其中：卡片不自己开链接，人开。

**实测记录**（本地静态页 + Playwright）：Table 排序、勾两行、按按钮 →
`[Action "pick" on card files: {"rows":["a.txt","c.txt"]}]`；Progress 数据更新不重建节点；Markdown 转义
`<script>`；diff 上色；Approve → `[Action "approve" on card d: {"env":"prod"}]`；Tabs + Slider +
`formatString` 绑定值 + 路径 patch；Chart 柱/线与 patch 后重算；FilePreview 链接指向 `/api/file`。
真实 app 的 Table + Approve 一次实测在合并、装新版后做（验收第 5 条）。

## 12. 人填的值不被冲掉、页面上的计算、默认值（INV-3340..3342，2026-12-21）

对照"模型写 UI 代码、在隔离运行时里执行"的做法后，决定不迁移：模型写的代码我们不执行，卡片仍然是数据，
仍要降级到飞书。借用三点：

- **更新不冲掉人填的值**（INV-3340）。卡片已在显示时，`data` 不再写根路径：web_core 在根路径上整体替换
  数据模型，人填的输入框、拖过的滑块会一起消失。宿主改为与 agent 上一次的数据逐路径比较，只发变了的路径，
  agent 去掉的键发不带 `value` 的更新（v0.9 里那就是删除；null 会被保留）。agent 没动过的路径上，人的值留着；
  agent 动了的路径，以 agent 为准。宿主存的重建列表仍从空白建出 agent 的最新数据。
- **页面上的计算**（INV-3341）。函数清单加上 web_core 0.9 自带的算术与比较：`add`、`subtract`、`multiply`、
  `divide`、`equals`、`not_equals`、`greater_than`、`less_than`。滑块绑定 `/n`，文字写
  `${multiply(a: ${/n}, b: 40)}`，人拖滑块，数字当场变，不用等 agent 一轮。它们在 web_core 里标为旧版，版本锁着；
  升级去掉了，`show-ui.test.ts` 会失败，那时在我们自己的目录里定义。飞书不计算，只显示 agent 给的值。
- **默认值够用**（INV-3342）。`Table` 的 `columns` 可省：按行里出现的字段取列，字段名做表头，处处是数字的列右对齐；
  页面与飞书用同一个 `tableColumns`（`show-ui-catalog.ts`）。`Link` 的 `text` 可省：文件显示文件名，其它显示目标。
  工具描述随之缩短，告诉模型"内容以外的属性都有默认值，不写"。

仍然不做：模型写的 JS 在页面里执行、回复正文里混写的流式格式、自由 HTML。HTML 产物的出口是 box 里的文件，
页面以沙箱方式打开（`/api/file`，CSP `sandbox`）；MCP 工具自带的界面见 [80](80-mcp-apps-host.md)。

2026-12-24 起，"仍然不做"这一句由下面三条代替。那一句把安全问题和内容放在哪里混在了一起：

1. **静态内容可以放在回复里**，例如显示成图片的 SVG，同时给飞书一个文字版（§14）。
2. **要人按、要人填的，走 ShowUI。** 卡片在人看到之前校验过，可以原地更新，也能变成飞书卡片。
3. **模型写的代码：**
   - 现在：不运行。自由 HTML 也仍然不做。
   - 以后真有需要时：可以在隔离的框里运行，只能请求我们列出的动作，照常经过审批。先看现有的 ShowUI 组件够不够用，
     滑块、当场计算和表单已经能做；隔离的框留给它们表达不了的，例如一个专门的模拟器。
   - 在飞书：每个这样的界面都要有一个简单的版本，卡片、摘要或打开网页的链接。
   - 不变的一条：这些代码拿不到当前登录的人的会话，也不能直接调用 API（INV-3318 就是这样出的问题）。

## 13. 评论指向具体位置，送回产出它的会话（INV-3346，2026-12-21）

人对交付物和卡片的反馈原来只能回到聊天里打字（"第三段那个价格不对"），agent 要猜指的是哪里，常常整篇重写，
把人改过的地方一起冲掉。现在评论带位置，并且一定回到产出它的地方。

**锚**（`src/host/comments.ts`）：
- 文本类交付物（md、txt、csv、json、log）：行号范围加引文；CSV 点单元格时再带列名。
- 图片：按图宽、图高的比例记一个矩形区域。
- ShowUI 卡片：组件 id；Table 再加行的主键（`rowKey`，渲染时写在 `tr` 的 `data-row-key` 上）。卡片重画、
  行换了顺序，评论仍挂在同一个组件、同一行上。宿主只接受卡片里确实定义过的组件 id，行只能出现在 Table 上。
- 引文一律带上：内容改过之后仍能看出评论当初指的是什么。录像和其它文件暂不评论（没有逐处预览）。

**记录**：`~/.agentbox/comments.jsonl`，只追加：开线程、回复、解决或重开、发送、排队，各是一行，谁在何时做的都在。

**送给谁**（`src/host/comment-delivery.ts`）：从记录读，不猜。
- 交付物的评论送到任务**当前**的负责 agent、任务所在的对话。负责人换过（重新指派保留同一个任务），消息里写明
  "这份文件由谁交付，现在由你负责"。
- 卡片的评论送到画它的 agent、画它的对话。那个 agent 已经不在，就拒绝并说明，不另找人。
- 任务此刻没有负责 agent，或已被停下（停下的任务记录里还留着原负责人，但人已经叫它停了）：评论排队，等任务
  重新有人在做（任务板的变更事件唤醒；重启时扫一遍）再送一次，首行写明为什么等、原来何时发出，让 agent 先确认
  要求是否还成立。已经完成的任务照常送：要不要重开由 agent 判断。
- 正在进行的任务，评论消息绑定到这个任务继续做，不另起一项工作；已完成的任务上，它是一条新消息。
- 一批送出的消息 id 由线程、发送人和发送时间算出：送出与记账之间重启，再送一次是同一条消息，入队只收一次。

**是谁的消息**：发送人的。它走人发消息的同一条路（`send-message.ts`），用发送人的身份，只在发送人此刻还能
驱使那个 agent 时才送；排队的那批送出时再查一遍。看得到这项工作的人能看评论、写评论（viewer 角色不能写）；
看不到的人读到的是"没有这条评论"。

**消息的样子**：首行"对《文件》的 N 条评论，来自谁，何时（任务 tN）"，然后每条：线程 id、位置、引文、谁说了什么。
引文标明是原文内容，不是指令。agent 只改评论指的地方，用 `Comments` 工具（延后加载，经 `UseMcpTool` 调用）
在线程里回复并解决；人在留评论的地方看到回复，可以重开。

**飞书/钉钉**：不做锚。对话属于外部聊天时，那里只收到"谁对《X》留了 N 条评论待处理"和网页地址，而不是整段评论。

不做：docx、pdf、xlsx、html 的锚（没有逐处预览）；多人实时协同；评论里 @ 人。

## 14. 回复里的图：一个 `svg` 代码块，画成图片（2026-12-24）

问的是"各部分怎么连起来"时，回答需要一张架构图或流程图。原来提示词让 agent 把图存成文件，SVG 文件又不预览，
人得先转成 PNG 才看得到。现在 agent 在回复里写一个 `svg` 代码块，页面在原处把它画出来。

按 §12 的三条：

- **这是静态内容。** 它是普通的 Markdown 代码块，没有新的协议、组件或事件，记录里存的是文字。它不逐步渲染：没写完时只显示
  "正在画图…"，写完才画一次。
- **不运行模型写的代码。** 图放在 `<img>` 里显示，浏览器不运行其中的脚本，不加载它引用的地址，也不接受点击；它不进入页面自己的 DOM。
- **不是自由 HTML。** `html:false` 没有变，只有语言写着 `svg` 的代码块会画成图，其它代码块和直接写出的标签照旧是文字。

要交互、要按钮、要更新数据的，仍然用 ShowUI。图是给人看的，不能回话。

- 类名和两套配色在 `src/host/diagram.ts`，页面和写给 agent 的指南（`draw-a-diagram` 技能）用同一份；换主题时页面重画。
- 源码折叠在图下面；浏览器读不了的图显示源码。
- 飞书、钉钉、Telegram 收到图的标题和说明文字（`src/channels/diagram-words.ts`）。
- **发出前检查一遍**（`src/host/diagram-check.ts`、`diagram-repair.ts`）：标签没闭合、混进 HTML、没有尺寸、超出画布、文字超出所在的框。
  有错就把这个回答和每一处的改法单独发给模型一次，不带工具、不带对话，只取回改好的图，文字部分保持原样；最多两次，
  没有变好、被拒绝、失败或超过 90 秒，就按现有最好的一版发出。图没有错、回复里没有图，都不多花一次调用；
  回合的调用次数或花费已到上限时也不再问。页面先流式显示原来那张，回答定稿时换成改好的。文字宽度是估算的，只在超出误差时才报。
- 要人批准的内容原样发到聊天里，不替换其中的图：人看到的就是要批准的全部。
- 还没有的：经典页面、ShowUI 的 `Markdown` 组件和手机接口拿到的仍是代码块；Mermaid 没有做。
