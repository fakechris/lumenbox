/**
 * The conversation the release walk has with one agent (INV-2388), in one place: what the person types, in each
 * language, and what the scripted model answers. `scripts/conversation-walk-fixture.ts` answers the model's requests
 * from `reply`; `scripts/conversation-walk.mjs` types `WORDS`. A reply is chosen by the newest thing the person said
 * (or the host said for them) and by how many tool rounds the turn has had since.
 *
 * A block may carry `wait` (ms before it streams): a long one keeps the turn open, which is how the walk catches it busy.
 */

export const WORDS = {
  zh: {
    report: "生成季度报告", essay: "写一段很长的总结", stopPeer: "继续另一个话题的工作",
    offlineHintFalse: "浏览器显示离线时仍然发送", failedRequestDraft: "请求失败后重试这条草稿",
    quoteDraft: "保留这段虚构草稿", quoteReply: "再补充一个虚构细节",
    ask: "问我一个问题", askAnswer: "欧洲", askInboxTopic: "在独立话题里提个问题", askTopic: "在话题里再问我一个问题", askTopicAnswer: "话题里回答：欧洲", crossPerson: "我不是 Chris，这个问题还在等他。",
    park: "十月对账推进一下", aside: "发票是发到哪个邮箱的？", parkAgain: "十月的对账卡在哪了", parkReply: "已经下载好了，放在 inbox/ 里", parkLong: "把十一月的账也逐项核对一遍", parkLongReply: "十一月的发票也下载好了，同样放在 inbox/ 里",
    asideConsent: "OpsOne 是做什么的？", asideResult: "发布说明有多长？",
    tell: "帮我按模板建一个 agent", tellAnswer: "叫它 Lumen，模板在 templates/ops.md",
    consentOne: "建一个叫 OpsOne 的成员", consentTwo: "建一个叫 OpsTwo 的成员", refuseWhy: "先别建，等名单定了再说",
    independent: "分析告警，独立核验，交给我验收。",
    foldWalk: "回忆四件事，再记一条", askMate: "请副本核对样例台账",
    answered: "我在等哪些事？把清单写进一个文件", deliver: "写一份发布说明，先给我看", sendBack: "标题里要写版本号",
    busy: "再生成一次季度报告", queued1: "六月的也对一下发票", queued2: "再看看六月的退款",
    sendNowBusy: "读一下年度报告", sendNowFirst: "先看五月的收据", sendNowSecond: "再核对五月的退款",
    streamed: "查一下登录为什么失败", midway: "我记得我是管理员啊",
    simulator: "说明模拟器验收的关键技术点",
    streamedLive: "再查一次登录日志", midwayLive: "昨天还能登录",
    later: "催一下合同盖章", two: "建两个", local: "在本机的文件夹里跑一下 npm test", attach: "看看这个文件", sendCopy: "把草稿作为文件发给我",
    planOnly: "整理两份草稿", resumePlan: "继续",
    workerStart: "启动并行子任务检查文件", workerFollowup: "补充一条无关说明", workerPair: "把这个文件分给两个后台子任务核对",
    setup: "把 acme 配好", setupAgain: "把 acme 配好，再试一次", slowRead: "用一句话说说进度",
    modelEmpty: "测试缺失的回复",
    modelAuth: "检查模型认证",
    modelConnect: "再发一次，看看模型连不连得上",
    multiStep: "按最新方法论正常重做一次",
    skillPreview: "准备组织技能分享草稿",
    formula: "用公式表示预测结果", draw: "画一下订单是怎么流转的", card: "做一张报名卡片",
  },
  en: {
    report: "Generate the quarterly report", essay: "Write a very long summary", stopPeer: "Carry on the work in the other topic",
    offlineHintFalse: "Send this while the browser says offline", failedRequestDraft: "Keep this draft after request failure",
    quoteDraft: "Keep this fictional draft", quoteReply: "Add one fictional detail",
    ask: "Ask me something", askAnswer: "Europe", askInboxTopic: "Ask a separate question in this topic", askTopic: "Ask me another question in the topic", askTopicAnswer: "Topic answer: Europe", crossPerson: "I am not Chris; this question is still waiting for them.",
    park: "Please reconcile October", aside: "Which mailbox does the invoice go to?", parkAgain: "Where is October's reconciliation stuck?", parkReply: "Downloaded it, it is in inbox/", parkLong: "Check November's books line by line too", parkLongReply: "November's invoice is downloaded too, also in inbox/",
    asideConsent: "What would OpsOne do?", asideResult: "How long are the notes?",
    tell: "Build an agent from my template", tellAnswer: "Call it Lumen; the template is templates/ops.md",
    consentOne: "Create one called OpsOne", consentTwo: "Create one called OpsTwo", refuseWhy: "Not until the roster is settled",
    independent: "Analyze the alerts, independently verify the results and submit the report for my sign-off.",
    foldWalk: "Recall four things, then note one", askMate: "Have the copy check the sample ledger",
    answered: "What is waiting for me? Put the list in a file", deliver: "Write the release notes and show me first", sendBack: "Put the version in the title",
    busy: "Generate the quarterly report again", queued1: "And June's invoices", queued2: "June's refunds too",
    sendNowBusy: "Read the annual report", sendNowFirst: "Check May's receipts first", sendNowSecond: "Then check May's refunds",
    streamed: "Find out why sign-in fails", midway: "I am an admin, I think",
    simulator: "Explain simulator testing in Chinese",
    streamedLive: "Check the sign-in log once more", midwayLive: "It worked yesterday",
    later: "Chase the contract stamp", two: "Create two", local: "Run npm test in my folder on this computer", attach: "Have a look at this file", sendCopy: "Send me the draft as a file",
    planOnly: "Organize two drafts", resumePlan: "continue",
    workerStart: "Start a background worker to check the file", workerFollowup: "One unrelated follow-up", workerPair: "Split checking this file between two background runs",
    setup: "Set up acme", setupAgain: "Set up acme again", slowRead: "Give me the progress in one line",
    modelEmpty: "Check a missing reply",
    modelAuth: "Check model authentication",
    modelConnect: "Send this again and see if the model connects",
    multiStep: "Redo the analysis normally from scratch",
    skillPreview: "Prepare a draft to share a skill with the organisation",
    formula: "Show the prediction as a formula", draw: "Draw how an order moves", card: "Make a sign-up card",
  },
};

/**
 * An asking message taller than the window (INV-2871): a long report, one paragraph an item, and at its end the one thing only
 * the person can do. The pill brings that end into view; centring such a message would leave both ends outside the window.
 */
const LONG_END = { zh: "剩下一步只有你能做：下载十一月的发票。", en: "One step is left that only you can do: download November's invoice." };
const longReport = (lang, item) => [...Array.from({ length: 40 }, (_, n) => item(n + 1)), LONG_END[lang]].join("\n\n");

/** An answer with a drawing in it (docs/79 §14): `box` is the words in its one box, and the first of the two runs out of it. */
const drawing = box => `<svg viewBox="0 0 680 120" xmlns="http://www.w3.org/2000/svg"><title>${box}</title><g class="c-blue"><rect x="40" y="30" width="160" height="56" rx="10"/><text class="th" x="120" y="58" text-anchor="middle">${box}</text></g></svg>`;
export const DRAWN = {
  zh: { before: "一共两步。", tooLong: "订单接口检查订单并保存到数据库再发消息", fits: "订单接口" },
  en: { before: "There are two steps.", tooLong: "Order API checks the order and saves it", fits: "Order API" },
};
/** A card the agent draws and then moves (docs/79 §6): its one field is the person's, its first step is done by the second call. */
export const CARD = {
  zh: { confirm: "确认座位", aisle: "靠过道（方便进出）", window: "靠窗（可以看风景）", back: "修改座位", name: "姓名", steps: ["查名单", "留座位"], entered: "米娅-仅草稿", made: "卡片做好了。" },
  en: { confirm: "Confirm seat", aisle: "Aisle for easy access", window: "Window with a view", back: "Change seat", name: "Name", steps: ["Check the list", "Hold a seat"], entered: "Mia-draft-only", made: "The card is ready." },
};
const seatCard = (words, pick) => {
  const buttons = pick ? ["back"] : ["aisle", "window"];
  const lines = buttons.flatMap(id => [id + ' = Button(' + id + 'label, "' + id + '")', id + "label = Text(" + JSON.stringify(words[id]) + ")"]);
  const header = pick ? "✓ " + words[pick] : words.confirm;
  const lang = ['root = Column([title, options])', 'title = Text(' + JSON.stringify(header) + ')', 'options = Row([' + buttons.join(", ") + '])', ...lines].join("\n");
  return call("ShowUI", { surface: "walk-confirm", lang }, "seat" + (pick || "Start"));
};
const cardDrawn = words => ({
  surface: "walk-sign-up", data: { name: "", steps: words.steps.map((label, at) => ({ label, status: at === 0 ? "doing" : "todo" })) },
  components: [{ id: "root", component: "Column", children: ["name", "steps"] }, { id: "name", component: "TextField", label: words.name, value: { path: "/name" } },
    { id: "steps", component: "Progress", steps: { path: "/steps" } }],
});
const drawn = box => `\`\`\`svg\n${drawing(box)}\n\`\`\``;

/** What the agent says, by language: the replies whose words the walk looks for in the thread. */
export const SAYS = {
  zh: {
    longEnd: LONG_END.zh, longWait: longReport("zh", n => `第 ${n} 段：十一月的账单明细，等发票到了再往下走。`),
    longNote: "请你做：登录供应商后台，下载十一月发票\n为什么是你：验证码只发到你的手机。",
    reportDone: "季度报告生成好了。", essay: "这是一段很长的总结。", stopPeerDone: "另一个话题的工作已完成。", region: "用哪个区域：欧洲还是美国？", askWait: "等你回答。", regionDone: "好，用欧洲。", topicRegionDone: "话题里的答案收到了。", crossPersonDone: "我会等 Chris 回答这个问题。",
    parkNote: "请你做：登录供应商后台，下载十月发票\n为什么是你：验证码只发到你的手机。", parkWait: "发票要你来下。",
    aside: "发到财务的那个邮箱。", parkDone: "收到，接着对账。", asideConsent: "它负责运维清单。", asideResult: "一页。",
    tellNote: "请告诉我：新 agent 叫什么名字，模板在哪里\n发生了什么：工作区里没有找到模板。\n为什么是你：名字和模板都在你那里。",
    tellWait: "告诉我名字和模板的位置，我就开始建。", tellDone: "收到：按 templates/ops.md 建 Lumen。",
    foldDone: "都看过了。", askMateWords: "麻烦核对样例台账第三行。",
    answeredDone: "清单在 waiting.md 里：合同盖章和十月发票。", consentWait: "等你在卡片上点一下。", notesV1: "发布说明：修好了登录。", notesV2: "发布说明 0.4.18：修好了登录。", delivered: "发布说明交给你看了。",
    notesDraft: "发布说明初稿", notesRevised: "标题带上了版本号", notesEvidence: "发布说明正文",
    queuedDone: "六月的也看了：数字对得上。", laterNote: "请你做：去法务那里给合同盖章\n为什么是你：章在你那里。", laterWait: "等你盖章。",
    twoWait: "两个都等你点。", localWait: "等你同意在本机运行。", ok: "好的。", closed: "按你说的做完了。",
    workerStarted: "文件检查任务已开始。", workerFollowupDone: "收到，这条补充我也记下了。", workerDone: "文件内容已读取。",
    fileRead: "读到了，里面写着 WALK-42。", sentCopy: "草稿在这里。", fileMissing: "文件里没有我要找的内容。",
    streamA: "三次全中，不是偶发。我把这轮的日志挖出来。", streamB: "三次都失败。我换个方向查：看用的是哪个 client ID。", midwayDone: "是管理员也一样：卡在组织授权上。",
    setupWait: "在卡片上填一下地址和密钥，我就接着配。", setupDone: "acme 配好了，密钥没出现在输出里。", setupLeak: "密钥出现在了输出里。", slowDone: "进度一句话：都在按计划走。",
    urlFor: "平台地址", keyFor: "copilot 接口的密钥", keyStep: "在控制台里新建一个密钥，复制到卡片上",
    multiStepNote1: "明白，把标注那套去掉，先读原始数据。", multiStepNote2: "明白了，不搞标注那套，继续读下一份。", multiStepNote3: "数据都读完了，开始整理结果。",
    multiStepTell: "阶段进展：已确认无需标注，正在生成最终稿。", multiStepDone: "已按最新方法论重新整理完成。",
  },
  en: {
    longEnd: LONG_END.en, longWait: longReport("en", n => `Part ${n}: the November statement lines, waiting for the invoice.`),
    longNote: "Please do: Sign in to the vendor portal and download the November invoice\nWhy you: The code goes to your phone.",
    reportDone: "The quarterly report is ready.", essay: "Here is a very long summary.", stopPeerDone: "The work in the other topic is complete.", region: "Which region: Europe or the US?", askWait: "Waiting for your answer.", regionDone: "Europe it is.", topicRegionDone: "I got the answer in the topic.", crossPersonDone: "I will wait for Chris to answer this question.",
    parkNote: "Please do: Sign in to the vendor portal and download the October invoice\nWhy you: The code goes to your phone.",
    parkWait: "The invoice needs you.", aside: "To the finance mailbox.", parkDone: "Got it, reconciling now.", asideConsent: "It runs the ops checklist.", asideResult: "One page.",
    tellNote: "Please tell me: what to call the new agent, and where the template is\nWhat happened: There is no template in the workspace.\nWhy you: The name and the template are yours.",
    tellWait: "Tell me the name and where the template is, and I'll start.", tellDone: "Got it: building Lumen from templates/ops.md.",
    foldDone: "Looked through them.", askMateWords: "Kindly check line three of the sample ledger.",
    answeredDone: "The list is in waiting.md: the contract stamp and the October invoice.", consentWait: "Waiting for your press on the card.", notesV1: "Release notes: fixed sign-in.", notesV2: "Release notes 0.4.18: fixed sign-in.",
    delivered: "The release notes are with you.", queuedDone: "June checked too: the numbers match.",
    notesDraft: "the first draft", notesRevised: "the version in the title", notesEvidence: "the release notes",
    laterNote: "Please do: Take the contract to legal for the stamp\nWhy you: You hold the stamp.", laterWait: "Waiting on the stamp.",
    twoWait: "Both wait for your press.", localWait: "Waiting for your yes to run it on this computer.", ok: "OK.", closed: "Done as you said.",
    workerStarted: "The file-check worker is underway.", workerFollowupDone: "Got it; I have noted that follow-up too.", workerDone: "The file has been read.",
    fileRead: "Read it: it says WALK-42.", sentCopy: "Here is the draft.", fileMissing: "The file did not say what I expected.",
    streamA: "Three out of three: not a fluke. Digging out this round's log.", streamB: "All three failed. Trying another way: which client ID it uses.", midwayDone: "Admin or not: it stops at the organisation's grant.",
    setupWait: "Fill in the address and the key on the card and I'll carry on.", setupDone: "acme is set up; the key never showed in the output.", setupLeak: "The key showed in the output.", slowDone: "Progress in one line: all on plan.",
    urlFor: "the platform address", keyFor: "the copilot API key", keyStep: "Create a key in the console and paste it on the card",
    multiStepNote1: "Got it, dropping the annotation step and reading the raw data.", multiStepNote2: "Understood, skipping annotations and reading the next file.", multiStepNote3: "All files read, compiling the result now.",
    multiStepTell: "Progress update: skipping annotations and writing the final version.", multiStepDone: "Redone normally with the latest methodology.",
  },
};

/** What the person fills in on the agent's one card (INV-2496): an address, and a key that must never reach the page. Fake. */
export const SETUP = { url: "https://acme.example.test/api", key: "FAKE-KEY-0123456789abcdef" };

/** The file the walk gives the agent in the conversation (INV-2492), and the words in it the agent's answer repeats. */
export const FILE = { name: "walk-notes.txt", text: "WALK-42" };

/** The release notes the agent writes and delivers twice, a draft and its revision (INV-2740): one file with two versions on its panel. */
export const NOTES = "/home/box/work/notes.md";
export const DRAFT = "/home/box/work/draft.txt";

let ids = 0;
/** A tool call, tagged in its id so the next request can tell which steps of the plan were already taken. */
const call = (name, input, tag = name, extra = {}) => ({ type: "tool_use", id: `w-${tag}-${++ids}`, name, input, ...extra });
const text = (words, extra = {}) => ({ type: "text", text: words, ...extra });

/**
 * The answer to one model request. `said` is the newest person-side message that is not only tool results; `turn.rounds` how
 * many tool rounds came after it, `turn.done` the tags of the calls already made since (see `call`), and `turn.taskOf(words)`
 * the id of the task whose title starts with those words, or undefined: the host makes a task of most requests, and where it
 * did not, the agent makes one, as an agent does when work outlives one reply.
 */
export function reply(lang, said, turn) {
  const w = WORDS[lang], s = SAYS[lang], has = words => said.includes(words), { rounds, done, taskOf, seen } = turn;
  // Asked beside the turn for the drawing alone (host/diagram-repair.ts): late enough for the walk to see the first one stand by itself.
  if (has("<answer>") && has(DRAWN[lang].tooLong)) return [text(drawn(DRAWN[lang].fits), { wait: 2000 })];
  if (has(w.formula)) return [text(String.raw`\[
p=\arg\min_{k\in\{0,\ldots,9\}}
\left(\sum_{j=1}^{54}W_{k,j}\phi_j(X)\right)
\]

- \(X\)
- \(\phi(X)\)
- \(W\)
- \(p\)`)];
  if (has(w.draw)) return [text(`${DRAWN[lang].before}\n\n${drawn(DRAWN[lang].tooLong)}`)];
  const seat = /Action "(aisle|window|back)" on card walk-confirm/.exec(said);
  if (seat) return rounds ? [text(CARD[lang].made)] : [seatCard(CARD[lang], seat[1] === "back" ? undefined : seat[1])];
  if (has(w.card)) return rounds === 0 ? [
    seatCard(CARD[lang]),
    call("ShowUI", cardDrawn(CARD[lang])),
  ]
    : rounds === 1 ? [call("ShowUI", { surface: "walk-sign-up", patch: [{ path: "/steps/0/status", value: "done" }] }, "cardMoved")] : [text(CARD[lang].made)];
  if (has(w.skillPreview)) {
    const draft = { format: "skill-share/1", slug: "walk-notes", description: "Check notes", setup: "Choose a local folder.", instructions: "Check the notes." };
    if (rounds === 0) return [call("write_file", { path: "/home/box/work/skill-drafts/walk-notes.json", content: JSON.stringify(draft), overwrite: true })];
    if (rounds === 1) return [call("FindMcpTool", { tool: "PackTemplate" })];
    if (rounds === 2) return [call("UseMcpTool", { tool: "PackTemplate", arguments: { description: draft.description, skill_draft: draft.slug } })];
    return [text(lang === "zh" ? "草稿已准备好。" : "The draft is ready.")];
  }
  if (has("只记录每小时的触发") || has("record hourly triggers only")) {
    if (rounds === 1) return [call("edit_file", {
      path: "/home/box/work/skills/walk-paused-routine/SKILL.md", old: "Check the weekly notes.", new: "Check the hourly notes.",
    })];
    return rounds ? [text(lang === "zh" ? "已更新任务。" : "Updated the routine.")] : [call("edit_file", {
      path: "/home/box/work/skills/walk-paused-routine/SKILL.md", old: 'schedule: "0 9 * * 1-5"', new: 'schedule: "@hourly"',
    })];
  }
  if (has("walk-paused-routine")) {
    if (rounds === 1) return [call("edit_file", {
      path: "/home/box/work/skills/walk-paused-routine/SKILL.md", old: "invalid-cron", new: '"0 9 * * 1"',
    })];
    return rounds ? [text(seen?.includes("scheduler discovered") ? (lang === "zh" ? "已写入。" : "Written.") : seen)] : [call("write_file", {
      path: "/home/box/work/skills/walk-paused-routine/SKILL.md", overwrite: true,
      content: '---\ndescription: Walk the weekly schedule\nschedule: invalid-cron\ntimezone: Asia/Shanghai\npaused: true\nmode: auto\n---\nCheck the notes.',
    })];
  }
  if (has(w.planOnly) || said.trim() === w.resumePlan) {
    const resumed = said.trim() === w.resumePlan;
    return rounds < 1
      ? [call("SetTodos", { todos: [{ text: w.planOnly, status: resumed ? "done" : "doing" }] }, resumed ? "finishedList" : "openList")]
      : [text(resumed ? s.closed : (lang === "zh" ? "我稍后再查。" : "I'll look again later."))];
  }
  const workerPath = /^## Assignment: (?:文件检查|File check)[^\r\n]*\n(?:读取文件|Read the file): (\/[^\r\n]+)/m.exec(said)?.[1];
  if (workerPath && /^## Assignment: (?:文件检查|File check) B$/m.test(said)) return [text(lang === "zh" ? "没有执行核对。" : "No check was made.")];
  if (workerPath) {
    return rounds < 1
      ? [call("read_file", { path: workerPath }, "workerRead")]
      : [text(`${s.workerDone}\nHANDOFF: ${JSON.stringify({ status: "done", reason: "The synthetic file was read." })}`, { wait: 20000 })];
  }
  // One step, then one line the turn ends on (INV-2767): the line streams after the read the turn's start asked for has landed.
  if (has(w.simulator)) return [
    text("模拟器验收的关键技术点已经核实：**Xcode 自带的 `simctl` 能启动模拟器、安装 App、截图和录屏，但不能单靠它完成通用的界面识别和点击。**还需要接入 XCUITest、Appium 或专门的模拟器控制工具，Agent 才能真正操作并验证页面。"),
    text("以上是验收范围。", { wait: 1800 }),
  ];
  if (has(w.slowRead)) return rounds < 1 ? [call("bash", { command: "git log --oneline -3" })] : [text(s.slowDone, { wait: 1500 })];
  // Multiple narrated tool calls + one Tell + one closing reply in a single turn (INV-2771).
  if (has(w.multiStep)) {
    if (rounds === 0) return [text(s.multiStepNote1), call("bash", { command: "ls -1 data/" }, "ms1")];
    if (rounds === 1) return [text(s.multiStepNote2), call("bash", { command: "head -n 5 data/a.csv" }, "ms2")];
    if (rounds === 2) return [text(s.multiStepNote3), call("Tell", { text: s.multiStepTell }, "msTell"), call("bash", { command: "wc -l data/a.csv" }, "ms3")];
    return [text(s.multiStepDone)];
  }
  if (has(w.workerStart)) {
    const path = said.startsWith(w.workerStart) ? said.slice(w.workerStart.length).trim() : "";
    if (!path) return [text(s.workerStarted)];
    return rounds < 1
      ? [call("Fork", { action: "spawn", background: true, briefs: [{
        title: lang === "zh" ? "文件检查" : "File check",
        scope: `${lang === "zh" ? "读取文件" : "Read the file"}: ${path}`,
        mode: "explore",
        done_when: lang === "zh" ? "报告文件已读取" : "Report that the file was read",
      }] }, "workerFork")]
      : [text(s.workerStarted)];
  }
  // One piece of work, two background runs (INV-2676): its panel lists both. Only the person's own words send them out.
  if (said.startsWith(w.workerPair)) {
    const path = said.slice(w.workerPair.length).trim(), brief = part => ({
      title: `${lang === "zh" ? "文件检查" : "File check"} ${part}`, scope: `${lang === "zh" ? "读取文件" : "Read the file"}: ${path}`, mode: "explore",
      done_when: lang === "zh" ? "报告文件已读取" : "Report that the file was read",
    });
    return rounds < 1 ? [call("Fork", { action: "spawn", background: true, briefs: [brief("A"), brief("B")] }, "pairFork")] : [text(s.workerStarted)];
  }
  if (has(w.workerFollowup)) return [text(s.workerFollowupDone)];
  // A file handed with the message (the note the host adds, drop-files.ts): read it, then say what it says.
  const handed = /\[随这条消息收到的文件: (\S+) \(/.exec(said)?.[1];
  if (handed) return rounds < 1 ? [call("read_file", { path: handed }, "read")] : [text(String(turn.seen ?? "").includes(FILE.text) ? s.fileRead : s.fileMissing)];
  // One card for an address and a key (INV-2496); answered, the sandbox command names the key and the reply says whether the
  // output it read held the key's name or the key itself (the walk's box echoes what it was given, as a careless CLI does).
  if (said.includes("ACME_BASE_URL = ")) {
    const url = /ACME_BASE_URL = (\S+)/.exec(said)?.[1] ?? "";
    if (rounds < 1) return [call("bash", { command: `acme config init --base-url ${url} --copilot-api-key-stdin`, secrets: ["ACME_COPILOT_API_KEY"], secret_stdin: "ACME_COPILOT_API_KEY" }, "setup")];
    const out = String(turn.seen ?? "");
    return [text(out.includes("[vault:ACME_COPILOT_API_KEY]") && !out.includes(SETUP.key) ? s.setupDone : s.setupLeak)];
  }
  if (has(w.setup)) {
    return rounds < 1 ? [call("AskSecret", { items: [
      { id: "ACME_BASE_URL", kind: "value", description: s.urlFor, example: "https://acme.example.com/api" },
      { id: "ACME_COPILOT_API_KEY", kind: "secret", description: s.keyFor, steps: [s.keyStep], link: "https://console.acme.example.test/keys", use: "sandbox" },
    ] }, "askcard")] : [text(s.setupWait)];
  }
  // The calls in order, each once; then the closing words.
  const plan = (steps, last) => {
    for (const [tag, make] of steps) { if (done.includes(tag)) continue; const block = make(); if (block) return [block]; }
    return [text(last)];
  };
  const onTask = words => ["create", () => (taskOf(words) ? null : call("Tasks", { action: "create", title: words }, "create"))];
  const update = (words, input, tag = "update") => [tag, () => call("Tasks", { action: "update", id: taskOf(words), ...input }, tag)];
  // One long step: what the person sends meanwhile waits for its end, the next boundary, and is "not read yet" until then.
  if (has(w.busy)) return rounds < 1 ? [call("bash", { command: "python report.py --all" })] : [text(s.queuedDone, { wait: 4000 })];
  if (has(w.queued1) || has(w.queued2)) return [text(s.queuedDone)];
  if (has(w.sendNowFirst) && has(w.sendNowSecond)) return [text(s.ok)];
  // Four steps in a row that only look, then a note to memory (INV-3303): what a fold says of them, and that a call to
  // remember is a step, not a line saying it was remembered.
  if (has(w.foldWalk)) return rounds < 1
    ? [...[1, 2, 3, 4].map(n => call("Recall", { query: "walk fold " + n }, "look" + n)), call("RememberFact", { fact: "walk fold fact" }, "note")] // four different looks: the same call four times is refused as a repeat
    : [text(s.foldDone)];
  // A request made of a teammate (INV-3304): the copy takes it up in its own conversation and answers.
  if (has(w.askMate)) return rounds < 1 ? [call("SendToAgent", { target_id: "Ada copy", message: s.askMateWords }, "askMate")] : [text(s.ok)];
  if (has(w.sendNowBusy)) return rounds < 1 ? [call("read_file", { path: "/work/annual.txt" })] : [text(s.ok)];
  // Words shown via Tell mid-turn, then a wait so the turn stays open while the person speaks below those words (INV-2495).
  if (has(w.midway)) return [text(s.midwayDone)];
  if (has(w.midwayLive)) return [text(s.ok)];
  // Words told, then words streamed a while later before a step (INV-2821): the person speaks in between, and the streamed words
  // come in while that message is still being sent.
  if (has(w.streamedLive)) return rounds < 1 ? [call("Tell", { text: s.streamB }, "streamTell")]
    : rounds < 2 ? [text(s.streamA, { wait: 4000 }), call("bash", { command: "grep -c denied auth-1.log" }, "grep", { wait: 3000 })] : [text(s.ok)];
  if (has(w.streamed)) return rounds < 1
    ? [call("Tell", { text: `${s.streamA}\n${s.streamB}` }, "streamTell"), call("bash", { command: "grep -c denied auth-1.log" }, "grep")]
    : [text(s.ok, { wait: 6000 })];
  if (has(w.report)) return rounds < 3 ? [call("bash", { command: `python report.py --step ${rounds + 1}` })] : [text(s.reportDone)];
  if (has(w.essay)) return [text(s.essay, { wait: 60000 })];
  if (has(w.stopPeer)) return [text(s.stopPeerDone)];
  if (has(w.crossPerson)) return [text(s.crossPersonDone)];
  if (has(w.askTopicAnswer)) return [text(s.topicRegionDone)];
  if (has(w.askAnswer)) return [text(s.regionDone)];
  const askDefault = lang === "zh" ? "默认按北区处理。" : "Default to North.";
  if (has(w.askInboxTopic)) return plan([["ask-inbox-topic", () => call("AskUser", { question: s.region, default: askDefault }, "ask-inbox-topic")]], s.askWait);
  if (has(w.askTopic)) return plan([["ask-topic", () => call("AskUser", { question: s.region, default: askDefault }, "ask-topic")]], s.askWait);
  if (has(w.ask)) return plan([["ask", () => call("AskUser", { question: s.region + "\nsh scripts/install.sh\nsh scripts/verify.sh", default: askDefault }, "ask")]], s.askWait);
  // The host telling the agent what the person said on a card: the agent carries on from it and moves the work on, as it should.
  const notice = /answered on (t\d+)/.exec(said)?.[1];
  // `wait`: the agent takes a moment before moving it on, so the line the answer left can be read before it becomes "ended".
  const close = (id, wait) => ["close", () => (id ? call("Tasks", { action: "submit", id, note: s.closed, evidence: ["the conversation: what the person said"] }, "close", wait ? { wait } : {}) : null)];
  if (has(w.parkReply) || has(w.parkLongReply)) return plan([close(notice)], s.parkDone);
  if (has(w.aside)) return [text(s.aside)];
  if (has(w.asideConsent)) return [text(s.asideConsent)];
  if (has(w.asideResult)) return [text(s.asideResult)];
  // A question answered in a file and submitted, as the tool teaches: nobody set it up to be accepted, so it asks nothing (docs/121 §5).
  if (has(w.independent)) {
    const path = "/home/box/work/report.md";
    return plan([update(w.independent, { sign_off: true }), ["write", () => call("write_file", { path, content: "SLA" }, "write")],
      ["hand", () => call("DeliverFile", { path, note: "SLA" }, "hand")],
      ["submit", () => call("Tasks", { action: "submit", id: taskOf(w.independent), note: "SLA", evidence: [path] }, "submit")]], "SLA");
  }
  if (has(w.answered)) {
    const path = "/home/box/work/waiting.md";
    return plan([["write", () => call("write_file", { path, content: "- contract stamp\n- October invoice\n" }, "write")],
      ["hand", () => call("DeliverFile", { path, note: s.answeredDone }, "hand")],
      ["submit", () => call("Tasks", { action: "submit", id: taskOf(w.answered), note: s.answeredDone, evidence: ["waiting.md: the list"] }, "submit")]], s.answeredDone);
  }
  // Asked again where it is stuck: the agent parks the same work on the person again, a new request (INV-2491).
  if (has(w.parkAgain)) return plan([update(w.park, { status: "blocked", note: s.parkNote })], s.parkWait);
  // The same, in a message longer than the window (INV-2871): what it asks is at its end.
  if (has(w.parkLong)) return plan([onTask(w.parkLong), update(w.parkLong, { status: "blocked", note: s.longNote })], s.longWait);
  if (has(w.park)) return plan([onTask(w.park), update(w.park, { status: "blocked", note: s.parkNote })], s.parkWait);
  if (has(w.tellAnswer)) return plan([close(taskOf(w.tell), 3000)], s.tellDone);
  if (has(w.tell)) return plan([onTask(w.tell), update(w.tell, { status: "blocked", note: s.tellNote })], s.tellWait);
  const named = /(?:建一个叫|Create one called) (\w+)/.exec(said)?.[1];
  if (named) return plan([["make", () => call("CreateAgent", { name: named, role: "Runs the ops checklist" }, "make")]], s.consentWait);
  if (has(w.two)) return rounds < 1 ? [call("CreateAgent", { name: "OpsThree", role: "Ops" }), call("CreateAgent", { name: "OpsFour", role: "Ops" })] : [text(s.twoWait)];
  // The notes as a file, delivered and submitted with a line of evidence naming it by its path in the sandbox; sent back, the same path again.
  const notes = (words, note) => [["write", () => call("write_file", { path: NOTES, content: words, overwrite: true }, "write")],
    ["handover", () => call("DeliverFile", { path: NOTES, note, task_id: taskOf(w.deliver) }, "handover")]];
  const submit = words => ["submit", () => call("Tasks", { action: "submit", id: taskOf(w.deliver), note: words, evidence: [`${NOTES}: ${s.notesEvidence}`] }, "submit")];
  if (has(w.sendBack)) {
    const revision = Array.from({ length: 80 }, (_, i) => (i + 1) + " · " + s.notesV2).join("\n\n");
    const appendix = "\n\n~~~\n" + "example\n".repeat(50) + "~~~";
    return plan([...notes(revision + appendix, s.notesRevised), submit(s.notesV2)], s.delivered);
  }
  if (notice) return plan([close(notice)], s.ok);
  if (has(w.deliver)) {
    return plan([onTask(w.deliver), update(w.deliver, { status: "doing", sign_off: true }), ...notes(s.notesV1, s.notesDraft), submit(s.notesV1)], s.delivered);
  }
  // A file told with words, its copy kept as sent (INV-2735); the walk then lets the copy go for space (INV-2769).
  if (has(w.sendCopy)) {
    return plan([["draft-write", () => call("write_file", { path: DRAFT, content: "Draft, as sent.\n", overwrite: true }, "draft-write")],
      ["draft-tell", () => call("Tell", { text: s.sentCopy, files: [DRAFT] }, "draft-tell")]], s.ok);
  }
  if (has(w.later)) return plan([onTask(w.later), update(w.later, { status: "blocked", note: s.laterNote })], s.laterWait);
  if (has(w.local)) return plan([["run", () => call("local_run", { command: "npm test", why: lang === "zh" ? "看看文件夹里有什么" : "See what is in the folder" }, "run")]], s.localWait);
  if (said.startsWith("[scheduled]")) {
    return plan([["routine-outcome", () => call("ReportRoutineOutcome", { outcome: "done" }, "routine-outcome")]], s.ok);
  }
  return [text(s.ok)];
}
