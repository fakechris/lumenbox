import { TurnLedger } from "../src/host/resume.ts";
/** Anonymous, isolated production server for browser geometry checks. No model or box. */
// It writes a roster, tasks and an agent wherever AGENTBOX_HOME points, and without it that is the live installation:
// started by hand once, it replaced a person's roster with its one test admin (2026-11-26). Its callers pass a fresh one.
if (!process.env.AGENTBOX_HOME || process.env.AGENTBOX_HOME === join(homedir(), ".agentbox")) {
  process.stderr.write("ui-layout-fixture: set AGENTBOX_HOME to a fresh temporary directory; it writes a roster, tasks and an agent there.\n");
  process.exit(2);
}
import { AgentRegistry } from "../src/agents/registry.ts";
import { Principals } from "../src/host/principals.ts";
import { TaskStore } from "../src/host/tasks.ts";
import { startWebServer } from "../src/web/server.ts";
import { agentboxHome } from "../src/config.ts";
import { join } from "node:path";
import { homedir } from "node:os";
import { buildWakePrompt } from "../src/host/prompt.ts";
import { DIAGRAM_EXAMPLE } from "../src/host/diagram-skill.ts";
import { BOX_VOLUMES, KubernetesBoxDriver } from "../src/box/kubernetes-box.ts";
import { KubeBoxes } from "../src/control/kube-box.ts";
import { staticDecision } from "../src/control/policy.ts";
import { fakeKubeApi } from "../src/control/testing/fake-kube.ts";

// --personal-boxes: two members with Kubernetes computers on a fake cluster, one stuck on its image (INV-2042).
const personal = process.argv.includes("--personal-boxes"), member = (id: string, name: string) => ({ id, name, role: "driver" as const, identities: [`web:${id}`] });
new Principals().save([{ id: "layout-viewer", name: "Layout reader", role: "admin", identities: ["web:layout-viewer"] },
  ...(personal ? [member("alice", "Alice"), member("bob", "Bob")] : [member("layout-peer", "Layout peer")])]); // a second person: the box is a team sandbox (INV-2420)
const cluster: { waitingReason?: string } = {}, image = "fakechris/lumenbox:0.4.9";
const personalBoxDriver = personal ? new KubernetesBoxDriver({ image, decision: staticDecision({}),
  boxes: new KubeBoxes({ api: fakeKubeApi(cluster).api, namespace: "fixture", defaultImage: () => image, volumes: BOX_VOLUMES, pollIntervalMs: 1, startTimeoutMs: 50 }) }) : undefined;
const registry = new AgentRegistry(join(agentboxHome(), "agents"));
const agent = registry.create({ name: "Nova" });
const readingSample = [
  "## 发布前检查：同步与离线恢复",
  "这次更新解决了LumenBox在弱网下重复上传的问题。切换到 Wi-Fi 后，客户端会先检查本地草稿，再同步到云端，不会覆盖你在另一台设备上做的修改。",
  "在 Android 和 iOS 上各跑了 12 轮测试，平均同步耗时从 1.8 s 降到 640 ms。完整记录见 `sync-report.json`。",
  "### 还需要确认什么？",
  "- **断网编辑**：打开项目，修改标题后关闭网络。\n- **恢复连接**：等状态变为 Synced，再到 Web 端核对。",
  "如果30秒后仍显示Pending，请保留草稿，复制错误码并发给我。",
].join("\n\n");
registry.appendTranscript(agent.id, { role: "assistant", text: process.argv.includes("--reading") ? readingSample : "Anonymous layout fixture", at: new Date().toISOString() });
const tasks = new TaskStore(join(agentboxHome(), "tasks.jsonl"));
const task = tasks.create({ title: "Install the approved skill · 安装指定技能", requester: "layout-viewer", assigneeId: agent.id, conversation: "main", origin: { kind: "user" }, signOff: true, description: "## Expected result\nInstall the approved skill and retain the original files.\n\n- Verify the installed artifact\n- Return the loading evidence" })!;
tasks.deliveryCommand(task.id, "submit", agent.id, { evidence: ["Approved artifact and loading report"] });
if (process.argv.includes("--work-scale")) {
  for (let n = 1; n < 1600; n++) tasks.create({ title: `Target work ${n} · 用户工作`, requester: "layout-viewer", assigneeId: agent.id, conversation: "main", origin: { kind: "user" } });
  for (let n = 0; n < 10; n++) tasks.create({ title: `Internal probe fixture ${n}`, requester: agent.id, assigneeId: agent.id, conversation: "main", origin: { kind: "internal" } });
  registry.appendTranscript(agent.id, { role: "user", fromPerson: true, text: "Install the approved skill", at: new Date().toISOString() });
  registry.appendTranscript(agent.id, { role: "user", host: true, text: "Host-only execution context that must not be shown as the user's request", at: new Date().toISOString() });
  const turns = new TurnLedger(join(agentboxHome(), "turns.jsonl"));
  const scope = { id: "fixture-turn", workId: "fixture-work", agentId: agent.id, executionId: "fixture-execution", attempt: 1, boxId: registry.box.id, conversation: "main", contextEpoch: 0, taskBinding: { taskId: task.id, role: "executor" as const } };
  turns.begin({ ...scope, about: "Synthetic retained installation steps" });
  for (let n = 0; n < 2000; n++) {
    const call = { type: "tool_use", id: `fixture-call-${n}`, name: "read_file", input: { path: `skill-part-${n}.md` } };
    registry.appendTranscript(agent.id, { role: "assistant", kind: "blocks", turnId: scope.id, executionId: scope.executionId, blocks: [call] } as never);
    turns.observeExecution({ ...scope, event: "step", recordId: `fixture-start-${n}`, toolUseId: call.id, tool: call.name, phase: "start", at: new Date(1000 + n).toISOString() });
    registry.appendTranscript(agent.id, { role: "user", kind: "results", turnId: scope.id, executionId: scope.executionId, blocks: [{ type: "tool_result", tool_use_id: call.id, content: "Verified original file bytes " + n }] } as never);
    turns.observeExecution({ ...scope, event: "step", recordId: `fixture-end-${n}`, toolUseId: call.id, tool: call.name, phase: "end", isError: false, at: new Date(5000 + n).toISOString() });
  }
  turns.end(scope.id, "done");
}
if (process.argv.includes("--conversation")) {
  // A turn with steps and a delegation, then the teammate's replies and the answer (INV-1924): what the default level folds.
  const ada = registry.create({ name: "Ada" }), bob = registry.create({ name: "Bob" }), start = Date.parse("2026-11-20T09:00:00.000Z");
  const at = (seconds: number) => new Date(start + seconds * 1000).toISOString(), turnId = "fixture-conversation";
  registry.appendTranscript(ada.id, { role: "user", fromPerson: true, text: "Fix the export time zone and have Bob check it.", at: at(0) });
  registry.appendTranscript(ada.id, { role: "assistant", kind: "blocks", turnId, at: at(4), blocks: [
    { type: "text", text: "Looking at the export now." }, { type: "tool_use", id: "c1", name: "bash", input: { command: "npm test -- export" } },
  ] } as never);
  registry.appendTranscript(ada.id, { role: "user", kind: "results", turnId, at: at(70), blocks: [{ type: "tool_result", tool_use_id: "c1", content: "1 failing: DST offset" }] } as never);
  const calls = [
    { type: "tool_use", id: "c2", name: "read_file", input: { path: "src/export.ts" } },
    { type: "tool_use", id: "c3", name: "edit_file", input: { path: "src/export.ts", old: "offset = 0", new: "offset = zoneOffset(at)" } },
    { type: "tool_use", id: "c4", name: "edit_file", input: { path: "src/export.test.ts", old: "// dst", new: "test(\"dst\", () => {})" } },
    { type: "tool_use", id: "c5", name: "SendToAgent", input: { target_id: bob.id, text: "please check the DST branch of src/export.ts" } },
  ];
  calls.forEach((call, n) => {
    registry.appendTranscript(ada.id, { role: "assistant", kind: "blocks", turnId, at: at(80 + n * 90), blocks: [call] } as never);
    registry.appendTranscript(ada.id, { role: "user", kind: "results", turnId, at: at(120 + n * 90), blocks: [{ type: "tool_result", tool_use_id: call.id, content: "ok" }] } as never);
  });
  registry.appendTranscript(ada.id, { role: "assistant", turnId, text: "Fixed the DST branch in src/export.ts; Bob is checking it.", at: at(472) });
  const inbound = (text: string, n: number) => ({ id: `m${n}`, fromId: bob.id, fromName: "Bob", text, priority: false, receivedAt: at(500 + n) });
  registry.appendTranscript(ada.id, { role: "user", text: buildWakePrompt([inbound("Checked the DST branch: correct.", 1), inbound("One nit: the test name could say which zone.", 2)]), at: at(510) });
  registry.appendTranscript(ada.id, { role: "assistant", text: "Bob confirmed the fix. The export now keeps the time zone.", at: at(530) });
}
if (process.argv.includes("--diagram")) {
  // A reply with a drawing in it (docs/79 §14): the skill's own example, and what a hostile one would try.
  const hostile = '<script>window.drawingRan = true</script><image href="/api/agents" width="1" height="1" onerror="window.drawingRan = true"/>';
  registry.appendTranscript(agent.id, { role: "user", fromPerson: true, text: "How is an order processed?", at: new Date().toISOString() });
  registry.appendTranscript(agent.id, { role: "assistant", text: "Here is the path of one order.\n\n```svg\n" + DIAGRAM_EXAMPLE.replace("</svg>", hostile + "</svg>") + "\n```\n\nThe worker charges the card.", at: new Date().toISOString() });
}
if (process.argv.includes("--needs")) {
  // What waits on the person (INV-2189): something only they can do elsewhere, and a go-ahead with the agent's two outcomes.
  // The first is shaped as the owner's own (INV-2422): a title of three lines, an account of a dozen with links in it, and what
  // the agent did not verify; then a request for words, answered by replying below.
  const act = tasks.create({ title: "https://x.com/nickvasilescu/status/2126983150140051763 请你看一下这个推，后面评论区有很多人都跟了帖子", requester: "layout-viewer", assigneeId: agent.id, conversation: "main", origin: { kind: "user" } })!;
  tasks.update(act.id, { status: "blocked", note: [
    "请你做：① 在浏览器里登录 X，把这条推的回复区（200 条）导出/粘贴给我，或给我一个能读回复的接口凭据；② 跑一次 `agentbox box up`，让我能用 box 上的 involute MCP 凭据写 research inv 并传附件。",
    "发生了什么：推文正文已拿到（Nick Vasilescu，Orgo 联创：AI 现在缺的是统一的 agent 前端，他日常用 Grok Bot / Hermes / OpenClaw / Muse / Devin，每个都在自己的孤岛里，并回帖推 orgo.ai）。但评论区只公开了 2 条：@daleverett 推 flashdrive.ai、作者自己推 orgo.ai，其余全部落在 X 登录墙后。已试过 x.com 原页、twitter.com、r.jina.ai 渲染、xcancel（451 服务暂停）、nitter.poast/lightbrd/nitter.space/tiekoetter/nuku.twiiit（403 或 Anubis 验证墙）、sotwe、twstalker（403），均拿不到回复列表。X 的回复列表要登录态或 API 凭据，我没有；involute.lumenopen.com 是私有工作区，写入要走 /mcp + Bearer 令牌，而我的 box 现在没启动，没有 bash/curl 也读不到 box 上的凭据。",
    "怎么做：X 那边 —— 打开帖子，用任意 thread 导出工具或直接选中回复区复制给我（https://x.com/nickvasilescu/status/2126983150140051763）。involute 那边 —— 在终端跑 `agentbox box up`，起来后我从 box 的 MCP 配置里取令牌。",
    "我同时在做：LumenBox 侧的对标材料已读完（README、设计四问、MCP 端点、每 agent 一个 X11 桌面、证据记录），可以先写出对比维度和模板，等名单到了逐个填。",
    "仍归你检查：评论区里哪些算\"自荐项目\"（有些是提问或转发），以及是否要连非项目的产品账号一起收。",
  ].join("\n") }, agent.id);
  const release = tasks.create({ title: "Renewal notices · 续费通知", requester: "layout-viewer", assigneeId: agent.id, conversation: "main", origin: { kind: "user" } })!;
  tasks.update(release.id, { status: "blocked", options: ["Send it", "Don't send"], note: "Please approve: Send the renewal notice to 214 customers\nWhy you: It goes out under your name." }, agent.id);
  const tell = tasks.create({ title: "New agent · 新成员", requester: "layout-viewer", assigneeId: agent.id, conversation: "main", origin: { kind: "user" } })!;
  tasks.update(tell.id, { status: "blocked", note: "Please tell me: What should the new agent be called?\nWhy you: The name is yours to choose." }, agent.id);
  registry.appendTranscript(agent.id, { role: "assistant", text: "推文正文已拿到，但评论区其余回复都在 X 登录墙后。我需要你两样东西：一是这条推的回复区内容（登进去用 thread 导出，或者直接选中复制给我，贴 30 条也行）；二是跑一句 `agentbox box up`。", at: new Date().toISOString() });
}
let base = "";
const stop = await startWebServer({ port: 0, host: "127.0.0.1", useBox: false, token: "layout-fixture", onLog: () => {}, onReady: url => { base = url; },
  ...(personalBoxDriver ? { personalBoxDriver } : {}) });
if (personal) {
  const as = async (who: string, path: string, body: unknown) => {
    const response = await fetch(base + path, { method: "POST", body: JSON.stringify(body),
      headers: { authorization: "Bearer layout-fixture", "content-type": "application/json", "x-agentbox-user": `web:${who}` } });
    if (!response.ok) throw new Error(`${path} as ${who}: ${response.status} ${await response.text()}`);
  };
  await as("layout-viewer", "/api/quotas", { personBoxQuotas: { alice: 1, bob: 2 } });
  await as("alice", "/api/personal-boxes/create", { requestId: "alice-1", name: "Alice’s computer" });
  await as("bob", "/api/personal-boxes/create", { requestId: "bob-1", name: "Bob’s computer" });
  cluster.waitingReason = "ImagePullBackOff";
  await as("bob", "/api/personal-boxes/create", { requestId: "bob-2", name: "Bob’s second computer" });
}
process.stdout.write(JSON.stringify({ base, agent: agent.id, task: task.id }) + "\n");
process.on("SIGTERM", () => { stop(); process.exit(); });
