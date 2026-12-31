/**
 * The server the release walk talks to (INV-2388, scripts/conversation-walk.mjs): the real web server on a temporary
 * AGENTBOX_HOME, one admin and one agent, a scripted Anthropic-wire model on loopback (scripts/lib/walk-script.mjs) and an
 * in-memory sandbox, so the tools that need one (AskUser, bash) are offered. Started the way ui-layout-fixture.ts is: it
 * prints one line `{"base", ...}` on stdout and stops on SIGTERM.
 *
 * WALK_ROOT is the tree whose server is started (default: this one), so the same walk can be run against an older release.
 * Where that tree has the folders on this computer (INV-2394), one folder is connected for the agent and the walk can
 * report the app's daemon as running, which is what puts a command on this computer before the person.
 */
import { neutralBrief } from "../src/host/testing/brief.ts";
import { saidIn } from "../src/host/testing/told.ts";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { reply, WORDS } from "./lib/walk-script.mjs";

if (!process.env.AGENTBOX_HOME || process.env.AGENTBOX_HOME === join(homedir(), ".agentbox")) {
  process.stderr.write("conversation-walk-fixture: set AGENTBOX_HOME to a fresh temporary directory; it writes a roster and an agent there.\n");
  process.exit(2);
}
const root = resolve(process.env.WALK_ROOT ?? join(dirname(fileURLToPath(import.meta.url)), ".."));
const lang = process.env.WALK_LANG === "en" ? "en" : "zh";
// The walk's dropped-connection step retries the real budget. Shorten only this process, before the server (and its policy) is imported.
process.env.AGENTBOX_TRANSIENT_BASE_MS = "10";
process.env.AGENTBOX_TRANSIENT_MAX_MS = "20";
const from = async (path: string) => import(pathToFileURL(join(root, path)).href);
const { AgentRegistry } = await from("src/agents/registry.ts");
const { Principals, principalsPath } = await from("src/host/principals.ts");
const { startWebServer } = await from("src/web/server.ts");
const { agentboxHome } = await from("src/config.ts");
const { resolveProviderPreset } = await from("src/host/provider.ts");
let personalRosterFile = "";

const linkedSignIn = "web:chris-linked";
mkdirSync(dirname(principalsPath()), { recursive: true });
writeFileSync(principalsPath(), JSON.stringify({
  installation: { mode: "single-machine", ownerId: "chris" },
  principals: [{ id: "chris", name: "Chris", role: "admin", identities: ["web:chris", linkedSignIn] }],
}), { mode: 0o600 });
const registry = new AgentRegistry(join(agentboxHome(), "agents"));
const ada = registry.create({ name: "Ada" });
if (process.env.WALK_REPORT_FIXTURE === "1") {
  const { TaskStore } = await from("src/host/tasks.ts");
  const { writeSnapshot } = await from("src/host/task-deliverables.ts");
  const { ForkEvents } = await from("src/host/fork-events.ts");
  const tasks = new TaskStore(), report = tasks.create({ title: "Historical report", requester: "chris", assigneeId: ada.id });
  const name = "对比研究.md", path = "/home/box/work/research/" + name;
  for (const [turnId, text] of [["original", "Original report snapshot"], ["later", "Later report snapshot"]]) {
    const at = new Date().toISOString(), bytes = Buffer.from(text);
    tasks.deliver(report.id, { name, path, at, by: ada.id, run: turnId, note: "", size: bytes.length, sha256: writeSnapshot(tasks.path, report.id, bytes) });
    registry.appendTranscript(ada.id, { role: "assistant", text: `[${turnId === "original" ? "下载报告" : "新版报告"}](${path})`, at, turnId });
  }
  const forks = new ForkEvents(join(agentboxHome(), "fork-events.jsonl"));
  const id = "pw-walk-report", child = "fork/walk-report", now = new Date();
  forks.spawned({ id, agentId: ada.id, parent: "main", child, title: "Verify report figures", brief: "Count the items in the original report." }, now);
  forks.reported(id, "done", undefined, now);
  registry.appendTranscript(ada.id, { role: "assistant", text: "All 120 items were counted.", at: now.toISOString() }, child);
  registry.appendTranscript(ada.id, { role: "user", text: "[agent] Notices:\nInternal report reminder", forkReceipts: [{ id, message: "walk-receipt" }], at: now.toISOString() });
}
const { OutboxDrafts, OUTBOX_FILE } = await from("src/host/outbox-drafts.ts");
const receipts = new OutboxDrafts(join(agentboxHome(), OUTBOX_FILE));
const expiredRoutine = receipts.attention ? receipts.newId() : undefined;
if (expiredRoutine) {
  receipts.record({ id: expiredRoutine, agentId: ada.id, agentName: "Ada", principalId: "chris", conversation: "routine/brief",
    approvalId: "walk-expiry", kind: "message", target: "dingtalk:walk-brief", body: "private draft", why: "report",
    routine: { slug: "brief", contentHash: "v1", reason: "target_not_declared", declaration: { channel: "dingtalk", action: "send_message", target: "walk-brief" } } });
  await receipts.settled("walk-expiry", { how: "expired", by: "host" });
  receipts.connect({ chatFor: draft => draft.target, deliver: async () => ({ delivered: false }), tell: () => {} });
  receipts.record({ id: receipts.newId(), agentId: ada.id, agentName: "Ada", principalId: "chris", conversation: "routine/brief",
    approvalId: "walk-failed", kind: "message", target: "feishu:walk-unconfirmed", body: "private draft", why: "report",
    routine: { slug: "brief", contentHash: "v1", reason: "no_grant", declaration: { channel: "feishu", action: "send_message", target: "walk-unconfirmed" } } });
  await receipts.settled("walk-failed", { how: "allowed", scope: "once", by: "chris" });
}
let unsentReply: { chatKey: string; failedWork: string; question: { id: string; title: string }; theirs: { id: string; title: string } } | undefined;
if (process.env.WALK_REPLY_FIXTURE === "1" && existsSync(join(root, "src/web/unsent-replies.ts"))) {
  const { Deliveries, deliveriesPath } = await from("src/host/deliveries.ts");
  const { DeliveryRecovery } = await from("src/host/delivery-recovery.ts");
  const { Outbox } = await from("src/host/outbox.ts");
  const { TaskStore } = await from("src/host/tasks.ts");
  const home = agentboxHome(), deliveries = new Deliveries(deliveriesPath(home));
  const chatKey = "feishu:oc_walk_unsent", id = "walk-unsent-reply";
  const tasks = new TaskStore(), common = { requester: "chris", assigneeId: ada.id, origin: { kind: "user" as const } };
  const failed = tasks.create({ ...common, title: lang === "zh" ? "未送达的回复" : "Undelivered reply", conversation: "walk-unsent" })!;
  const question = tasks.create({ ...common, title: lang === "zh" ? "确认草稿" : "Confirm the draft", conversation: "walk-question" })!;
  tasks.turnFailed(failed.id, "Walk fixture: original send failed");
  tasks.update(question.id, { status: "blocked", note: "Approve the draft?", options: ["Yes", "No"] }, ada.id);
  // A request in the main conversation that waits on somebody who is neither reader of this walk (INV-3422).
  const theirs = tasks.create({ ...common, requester: "web:third", title: lang === "zh" ? "选封面" : "Pick the cover", conversation: "main" })!;
  tasks.update(theirs.id, { status: "blocked", note: "Which cover?", options: ["Plain", "Photo"] }, ada.id);
  const recovery = new DeliveryRecovery({
    deliveries, outbox: new Outbox(join(home, "outbox.jsonl")), decisionsPath: join(home, "delivery-dispositions.jsonl"),
    task: taskId => tasks.get(taskId), isWorking: () => false, reply: () => "", send: async () => { throw new Error("This reply must not be sent"); },
  });
  deliveries.open({ id, recoveryVersion: 1, kind: "request", agentId: ada.id, conversation: "walk-unsent", taskId: failed.id, chatKey, identity: "web:chris", at: new Date().toISOString(), before: 0 });
  recovery.claimOriginal(id);
  recovery.settleOriginal(id, { sent: false, reason: "Walk fixture: original send failed" });
  unsentReply = { chatKey, failedWork: failed.title, question: { id: question.id, title: question.title }, theirs: { id: theirs.id, title: theirs.title } };
}
// A second sandbox, attached and not running, with its own agent (INV-2420): the new-agent panel opened beside that agent
// must still make the new one in the person's own sandbox. Skipped where the tree cannot attach one this way.
let lab = "";
try {
  const tokenFile = join(dirname(agentboxHome()), "lab.token");
  writeFileSync(tokenFile, "walk-lab\n");
  const box = registry.attachBox({ id: "walk-lab", name: "lab", kind: "attached", endpoint: { baseUrl: "http://127.0.0.1:9", tokenFile }, displayFloor: 10, workDir: "/home/box/work", members: "everyone" });
  registry.create({ name: "Grok", boxId: box.id });
  lab = "Grok";
} catch { /* an older registry */ }

// A folder on this computer, connected read-only for Ada, and the switch on (INV-2394): only where the tree has them.
let folder = false;
if (existsSync(join(root, "src/host/this-computer.ts"))) {
  const { ThisComputer } = await from("src/host/this-computer.ts");
  const store = new ThisComputer(agentboxHome()), path = join(dirname(agentboxHome()), "walk-folder");
  mkdirSync(path, { recursive: true });
  store.setEnabled(true);
  store.connect({ path, via: "picker" }, { agentId: ada.id, agentKnown: true, by: "chris", isDirectory: () => true });
  folder = true;
}

// A record the host opened itself, waiting in a conversation nobody writes in (INV-2676): made the way the host makes one
// (work-root-store.ts `save`, "Host work: <id>") and read back at start as work that was interrupted. Nobody asked for
// it, so it is on no list a person reads first; the walk finds it under "System work" and stops it there.
let hostWork: { id: string; title: string; conversation: string } | undefined;
if (existsSync(join(root, "src/i18n/ui-next-system-work.ts"))) {
  const { TaskStore } = await from("src/host/tasks.ts");
  const store = new TaskStore(), conversation = "walk-held";
  store.workRoots.save([{ id: "walk-held-work", owner: ada.id, conversation, generation: 1, epoch: 0, status: "waiting", reason: "execution interrupted", wait: "interrupted", messages: [], peers: [], awaiting: [] }], []);
  const made = store.list().find((task: { requester: string }) => task.requester === "host");
  // Put off until the walk reaches it: a record that holds a conversation is under "Needs you", and every step before counts what waits.
  if (made) store.update(made.id, { snoozeUntil: "2099-01-01T00:00:00.000Z" }, "host");
  if (made) hostWork = { id: made.id, title: made.title, conversation };
}

// Work Chris asked for three days ago, which Ada proposes closing (INV-2738): it closes by itself if he says nothing, so it
// is his to read under "For your information", never counted under "Needs you" — in every step of the walk, not only its own.
let closing: { id: string; title: string } | undefined;
const nudged: { id: string; title: string }[] = [];
if (existsSync(join(root, "src/i18n/ui-next-ignored.ts"))) {
  const { TaskStore } = await from("src/host/tasks.ts");
  const store = new TaskStore();
  const asked = store.create({ title: "Tidy the walk notes", requester: "chris", assigneeId: ada.id, conversation: "walk-close", origin: { kind: "user" }, now: new Date(Date.now() - 3 * 86_400_000) });
  if (asked && "task" in store.proposeClose(asked.id, ada.id, "the notes were tidied in another request")) closing = { id: asked.id, title: asked.title };
  for (const title of ["Reconcile the walk ledger", "Review the walk archive"]) {
    // Eight days old, so from before a task kept its requester's roster id (INV-3420): it names the sign-in it was asked under.
    const task = store.create({ title, requester: "web:chris", assigneeId: ada.id, origin: { kind: "user" }, now: new Date(Date.now() - 8 * 86_400_000) });
    if (task && store.recordNudge(task.id, "idle")) nudged.push({ id: task.id, title });
  }
}

// A request Ada stopped on to ask, from before tasks kept a roster id (INV-3434): the name it waits on is a sign-in, which
// no member is, so nobody can answer it. Put off until the walk reaches it, as the host's record below is.
let nobodysWait: { id: string; title: string } | undefined;
if (existsSync(join(root, "src/i18n/ui-next-press.ts"))) {
  const { TaskStore } = await from("src/host/tasks.ts");
  const store = new TaskStore();
  const task = store.create({ title: "Sort the walk receipts", requester: "web:chris", assigneeId: ada.id, conversation: "walk-old", origin: { kind: "user" }, now: new Date(Date.now() - 8 * 86_400_000) });
  if (task) {
    store.update(task.id, { status: "blocked", note: "By month or by supplier?", options: ["By month", "By supplier"] }, ada.id);
    // Put off by the name it waits on, after it asked: a put-off from before the question says nothing about the question.
    store.update(task.id, { snoozeUntil: "2099-01-01T00:00:00.000Z" }, "web:chris");
    nobodysWait = { id: task.id, title: task.title };
  }
}

// The event ledger (INV-2695): a question in a chat taken to the background whose result is still owed, and one whose result
// was delivered, written by the intake's own rules before the server reads them. The walk finds both under System → Events.
let events: { owed: string; delivered: string; words: string } | undefined;
if (existsSync(join(root, "src/host/event-ledger.ts"))) {
  const { EventIntake } = await from("src/host/event-intake.ts");
  const { forkTag } = await from("src/host/pending-work.ts");
  const forks = [{ id: "pw-walk-1", agentId: ada.id, parent: "feishu-oc_walk", child: "fork/pw-walk-1", status: "running" }, { id: "pw-walk-2", agentId: ada.id, parent: "feishu-oc_walk", child: "fork/pw-walk-2", status: "running" }];
  const said = new Map<string, unknown[]>();
  const intake = new EventIntake({
    path: join(agentboxHome(), "events.jsonl"), bus: { supersede: () => [], isActive: () => false, personTurnsOf: () => [] }, forks: () => forks, settleIn: async () => {},
    readTranscript: (_agent: string, conversation: string) => said.get(conversation) ?? [], replyFor: () => (lang === "zh" ? "本周新增 12 个订阅。" : "12 new subscribers this week."),
    parked: () => false, toChat: async () => ({ delivered: true }), toPeople: async () => ({ delivered: true }), localeOf: () => lang, nameOf: () => "Ada",
  });
  const asked = (subject: string, fork: (typeof forks)[number]) => intake.answer({ agentId: ada.id, conversation: "feishu-oc_walk", replyTo: "feishu:oc_walk", messageId: "ask-" + fork.id, subject }, async () => {
    intake.forkEvent({ event: "fork.spawned", id: fork.id, causes: [{ id: "ask-" + fork.id }] }, fork);
    return lang === "zh" ? "好的，我在后台做。" : "On it.";
  });
  const words = lang === "zh" ? "这个月新增了多少订阅？" : "How many people subscribed this month?";
  await asked(lang === "zh" ? "这周新增了多少订阅？" : "How many people subscribed this week?", forks[1]!);
  forks[1]!.status = "done";
  said.set("feishu-oc_walk", [{ role: "user", text: `${forkTag("pw-walk-2")} A fork you started has finished`, causedBy: ["walk-wake"], forkReceipts: [{ id: "pw-walk-2", message: "walk-wake" }] }]);
  intake.forkEvent({ event: "fork.merged", id: "pw-walk-2" }, forks[1]!);
  await new Promise(resolve => setTimeout(resolve, 50));
  await asked(words, forks[0]!);
  const [delivered, owed] = intake.list().map((event: { id: string }) => event.id);
  events = { owed, delivered, words };
}

type Block = Record<string, unknown>;
const textOf = (content: unknown): string => typeof content === "string" ? content
  : Array.isArray(content) ? content.map(b => (b as Block).type === "text" ? String((b as Block).text) : "").join("") : "";
/** How many agent requests each person-side message started; auxiliary asks without the agent tool list are not turns. */
const turns = new Map<string, number>();
const goalWrites = new Map<string, number>();
const resumeDraftWrites = new Map<string, number>();
const budgetPrompt = lang === "zh" ? "请生成五份草稿" : "Write five drafts";
const stopPrompt = lang === "zh" ? "请持续写草稿，等我叫停" : "Keep writing drafts until I stop you";
const memberPrompt = lang === "zh" ? "请创建一个值班助手" : "Create a duty assistant";
const resumePrompt = lang === "zh" ? "请在五份草稿上完成交付" : "Finish a delivery from five drafts";
let routineResultRun = 0;
const closeWaits: { id: string; title: string; questionId: string; held: boolean }[] = [];
if (process.env.WALK_CLOSE_WAIT_FIXTURE === "1") {
  const { TaskStore } = await from("src/host/tasks.ts");
  const { QuestionWatch } = await from("src/host/question-expiry.ts");
  const { newPursuit } = await from("src/host/goal-mode.ts");
  const tasks = new TaskStore(), questions = new QuestionWatch(join(agentboxHome(), "questions.jsonl"));
  for (const held of [true, false]) {
    const title = held ? (lang === "zh" ? "确认时间安排" : "Confirm the schedule") : (lang === "zh" ? "确认草稿" : "Confirm the draft");
    const conversation = held ? "main" : "close-wait-capped", workId = "work-" + conversation;
    const question = held ? (lang === "zh" ? "用 UTC 还是本地时间？" : "UTC or local time?") : (lang === "zh" ? "应该用哪份草稿？" : "Which draft should I use?");
    const turnId = "turn-" + conversation, toolUseId = "ask-" + conversation;
    const pursuit = newPursuit({ objective: title, workId, completion: "answer" });
    const task = tasks.create({ title, requester: "chris", assigneeId: ada.id, conversation, origin: { kind: "user" },
      pursuit: held ? pursuit : { ...pursuit, status: "paused", pausedReason: "continuations" } });
    if (held) tasks.revalidate(task.id, "chris", { mayDrive: () => false });
    const at = new Date().toISOString();
    registry.appendTranscript(ada.id, { role: "user", text: title, at, fromPerson: true }, conversation);
    registry.appendTranscript(ada.id, { role: "assistant", kind: "blocks", at, turnId,
      blocks: [{ type: "tool_use", id: toolUseId, name: "AskUser", input: { question } }] }, conversation);
    const watched = questions.ask({ agentId: ada.id, agentName: "Ada", conversation, taskId: task.id, question, turnId, toolUseId, forPerson: "chris" }).question;
    closeWaits.push({ id: task.id, title, questionId: watched.id, held });
  }
}
/** The board as the server has it now: the tasks the person's messages became, with their titles. */
async function board(): Promise<{ id: string; title: string }[]> {
  const got = await (await fetch(`${base}/api/tasks`, { headers: { authorization: "Bearer walk", "x-agentbox-user": "web:chris" } })).json();
  return Array.isArray(got) ? got : got.tasks ?? [];
}
async function answer(body: { messages: { role: string; content: unknown }[]; tools?: unknown[] }): Promise<Block[]> {
  const brief = neutralBrief((body as { system?: unknown }).system);
  if (brief) return brief.content;
  const msgs = body.messages;
  let i = msgs.length - 1, rounds = 0;
  for (; i >= 0; i--) {
    const m = msgs[i]!;
    if (m.role !== "user") continue;
    const blocks = Array.isArray(m.content) ? m.content as Block[] : [];
    if (blocks.length && blocks.every(b => b.type === "tool_result")) { rounds++; continue; }
    break;
  }
  const said = i >= 0 ? textOf(msgs[i]!.content) : "";
  if (said.includes(WORDS[lang].modelEmpty)) return [];
  if (said.includes("SC-SLOW")) return [{ type:"text", text:"SC-LATE", wait:15000 }];
  if (said.includes("SC-ALPHA") && !said.includes("SC-ASK")) return [{ type: "text", text: "SC-ANSWER-A" }];
  if (said.includes("SC-ASK")) {
    const wire = JSON.stringify(body);
    const throughReply = wire.includes("SC-ANSWER-A");
    const ok = throughReply === said.includes("from answer") && wire.includes("SC-ALPHA") && !wire.includes("SC-BETA") && (!said.includes("again") || wire.includes("SC-FIRST"));
    return [{ type: "text", text: ok ? (said.includes("again") ? "SC-SECOND" : "SC-FIRST") : "SC-WRONG" }];
  }
  if (said.includes("WALK-MAIN-EDITION") && Array.isArray(body.tools)) {
    return rounds === 0 ? [{ type: "tool_use", id: "walk-main-outcome", name: "ReportRoutineOutcome", input: { outcome: "done" } }]
      : [{ type: "text", text: "Edition 417" }];
  }
  const failedRoutine = said.includes("WALK-ROUTINE-QUESTION");
  if ((said.includes("WALK-ROUTINE-RESULT") || failedRoutine) && Array.isArray(body.tools)) {
    if (rounds === 0) {
      if (!failedRoutine) routineResultRun++;
      return [{ type: "tool_use", id: "walk-routine-outcome", name: "ReportRoutineOutcome", input: failedRoutine
        ? { outcome: "failed", reason: "Could not read the sample." } : { outcome: "done" } }];
    }
    return [{ type: "text", text: failedRoutine ? "No sample result." : `Result from run ${routineResultRun}` }];
  }
  if (said === memberPrompt && Array.isArray(body.tools)) {
    return rounds === 0 ? [{ type: "tool_use", id: "walk-member-approval", name: "CreateAgent", input: { name: "OpsOne", role: "Ops" } }]
      : [{ type: "text", text: lang === "zh" ? "请先处理审批。" : "Please answer the approval first." }];
  }
  if (said.includes(resumePrompt) && Array.isArray(body.tools)) {
    const seq = Number(/continuation (\d+) of at most/.exec(said)?.[1] ?? 0);
    if (seq === 0) {
      return [{ type: "tool_use", name: "write_file", id: `resume-draft-${rounds}`, input: { path: `/home/box/work/resume-${rounds}.txt`, content: "original draft" }, wait: 20 }];
    }
    if (seq <= 3) return [{ type: "tool_use", name: "SetTodos", id: `resume-todo-${seq}-${rounds}`,
      input: { todos: [{ text: `Delivery not yet complete (${seq}:${rounds})`, status: "pending" }] }, wait: 20 }];
    if (rounds === 0) return [{ type: "tool_use", id: "resume-read-draft", name: "read_file", input: { path: "/home/box/work/resume-4.txt" } }];
    if (rounds === 1) {
      if (!JSON.stringify(msgs.at(-1)?.content).includes("original draft")) return [{ type: "text", text: "Saved draft missing; delivery could not be completed." }];
      return [{ type: "tool_use", id: "resume-write-delivery", name: "write_file",
        input: { path: "/home/box/work/resume-delivery.txt", content: "Final delivery from the original draft" } }];
    }
    if (rounds === 2) return [{ type: "tool_use", id: "resume-clear-todos", name: "SetTodos", input: { todos: [] } }];
    return [{ type: "text", text: lang === "zh" ? "已用保存的草稿完成交付。" : "Delivery complete using the saved drafts." }];
  }
  const limitCase = [budgetPrompt, stopPrompt].find(phrase => said.includes(phrase) || (said.startsWith("[last round]") && textOf(msgs[i - 1]?.content).includes(phrase)));
  if (limitCase !== undefined) {
    if (said.startsWith("[last round]")) return [{ type: "text", text: lang === "zh" ? "第一批草稿已保存，工作还没完成。" : "The first drafts are saved; the work is incomplete." }];
    if (Array.isArray(body.tools)) {
      const writes = goalWrites.get(limitCase) ?? 0;
      if (limitCase === budgetPrompt && writes >= 5) return [{ type: "text", text: lang === "zh" ? "五份草稿已完成。" : "All five drafts are complete." }];
      goalWrites.set(limitCase, writes + 1);
      return [{ type: "tool_use", name: "write_file", id: `walk-draft-${writes}`, input: { path: `/home/box/work/${limitCase === budgetPrompt ? "goal" : "cap"}-${writes}.txt`, content: "draft" }, wait: 20 }];
    }
  }
  if (rounds === 0 && Array.isArray(body.tools)) turns.set(said, (turns.get(said) ?? 0) + 1);
  const tasks = await board();
  const taskOf = (words: string) => tasks.find(task => task.title.startsWith(words.slice(0, 8)))?.id;
  // The tags of the calls made since (walk-script.mjs `call`), read off the assistant's turns after the message.
  const done = msgs.slice(i + 1).flatMap(m => (Array.isArray(m.content) ? m.content as Block[] : [])).filter(b => b.type === "tool_use")
    .map(b => /^w-([a-z]+(?:-[a-z]+)*)-/.exec(String(b.id))?.[1] ?? "");
  // What the tools answered since, so a reply can say what it read (a file given in the conversation, INV-2492).
  const seen = msgs.slice(i + 1).flatMap(m => (Array.isArray(m.content) ? m.content as Block[] : [])).filter(b => b.type === "tool_result").map(b => textOf(b.content)).join("\n");
  return reply(lang, said, { rounds, done, taskOf, seen }) as Block[];
}

const DELAY = Number(process.env.WALK_DELAY_MS ?? "300");
/** One answer on the Anthropic wire: streamed block by block, each after its `wait`, so a turn can be caught busy and cut. */
function respond(res: ServerResponse, body: { stream?: boolean }, blocks: Block[]) {
  const stop = blocks.some(b => b.type === "tool_use") ? "tool_use" : "end_turn";
  const msg = { id: "msg_" + Math.random().toString(36).slice(2), type: "message", role: "assistant", model: "walk", stop_reason: null, stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 10,
      ...(blocks[0]?.text === "SC-FIRST" ? { cache_read_input_tokens: 70, cache_creation_input_tokens: 20 }
        : blocks[0]?.text === "SC-SECOND" ? { cache_read_input_tokens: 10, cache_creation_input_tokens: 0 } : {}) } };
  if (body.stream !== true) {
    setTimeout(() => {
      if (res.destroyed) return;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ...msg, content: blocks.map(({ wait: _wait, ...b }) => b), stop_reason: stop }));
    }, Math.max(0, ...blocks.map(b => Number(b.wait ?? 0))));
    return;
  }
  res.writeHead(200, { "content-type": "text/event-stream" });
  const send = (event: string, data: unknown) => { if (!res.destroyed) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
  send("message_start", { type: "message_start", message: { ...msg, content: [] } });
  void (async () => {
    for (const [index, b] of blocks.entries()) {
      await new Promise(r => setTimeout(r, Number(b.wait ?? DELAY)));
      if (res.destroyed) return;
      if (b.type === "text") {
        send("content_block_start", { type: "content_block_start", index, content_block: { type: "text", text: "" } });
        send("content_block_delta", { type: "content_block_delta", index, delta: { type: "text_delta", text: b.text } });
      } else {
        send("content_block_start", { type: "content_block_start", index, content_block: { type: "tool_use", id: b.id, name: b.name, input: {} } });
        send("content_block_delta", { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: JSON.stringify(b.input) } });
      }
      send("content_block_stop", { type: "content_block_stop", index });
    }
    send("message_delta", { type: "message_delta", delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 10 } });
    send("message_stop", { type: "message_stop" }); res.end();
  })();
}
/** The newest user message only. Tool results are user-role too, and they do not carry the drop phrase. */
function latestUserText(body: { messages?: { role?: string; content?: unknown }[] }): string {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message?.role !== "user") continue;
    const content = message.content;
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) return "";
    return content.map(part => (typeof part === "object" && part !== null && "text" in part && typeof (part as { text?: unknown }).text === "string" ? (part as { text: string }).text : "")).join("\n");
  }
  return "";
}

let releaseAnnualRead!: () => void;
const annualRead = new Promise<void>(resolve => { releaseAnnualRead = resolve; });
let releaseStopPeer!: () => void;
const stopPeer = new Promise<void>(resolve => { releaseStopPeer = resolve; });
const model = createServer((req, res) => {
  const chunks: Buffer[] = []; req.on("data", c => { chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)); });
  req.on("end", () => {
    const raw = Buffer.concat(chunks).toString("utf8");
    if (req.url?.startsWith("/walk/turns")) { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify([...turns])); return; }
    if (req.url === "/walk/release-annual-read" && req.method === "POST") {
      releaseAnnualRead(); res.writeHead(204); res.end(); return;
    }
    if (req.url === "/walk/release-stop-peer" && req.method === "POST") {
      releaseStopPeer(); res.writeHead(204); res.end(); return;
    }
    if (req.url === "/walk/short-budget" && req.method === "POST") {
      const config = JSON.parse(readFileSync(configFile, "utf8"));
      writeFileSync(configFile, JSON.stringify({ ...config, turnBudget: { calls: 5 }, longWork: { continuations: 1 } }));
      res.writeHead(200); res.end(); return;
    }
    if (req.url === "/walk/resume-budget" && req.method === "POST") {
      const config = JSON.parse(readFileSync(configFile, "utf8"));
      writeFileSync(configFile, JSON.stringify({ ...config, longWork: { continuations: 8 } }));
      res.writeHead(200); res.end(); return;
    }
    if (req.url === "/walk/resume-writes") {
      const delivery = Buffer.from(files.get("/home/box/work/resume-delivery.txt") ?? "", "base64").toString("utf8");
      res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ drafts: [...resumeDraftWrites.values()], delivery }));
      return;
    }
    if (req.url === "/walk/add-other") {
      try {
        const path = principalsPath(), file = JSON.parse(readFileSync(path, "utf8")) as { installation?: Record<string, unknown> };
        file.installation = { ...(file.installation ?? {}), mode: "organisation" };
        writeFileSync(path, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600 });
        const principals = new Principals(path);
        principals.save([...principals.list(), { id: "other", name: "Other", role: "driver", identities: ["web:other"] }]);
        res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ principals: principals.list() }));
      } catch (error) { res.writeHead(500); res.end(String(error)); }
      return;
    }
    // Every sent copy let go as the store's limit would (INV-2769): what a full store looks like, on the server's own path.
    if (req.url === "/walk/kept-limit-zero") {
      void (async () => {
        try {
          const { keepUnderLimit } = await from("src/host/kept-limit.ts");
          const kept = keepUnderLimit(join(process.env.AGENTBOX_HOME!, "tasks.jsonl"), 0);
          res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(kept));
        } catch (error) { res.writeHead(500); res.end(String(error)); }
      })();
      return;
    }
    if (req.url === "/walk/restore-personal") {
      try {
        const path = principalsPath(); writeFileSync(path, personalRosterFile, { mode: 0o600 });
        const principals = new Principals(path);
        res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ principals: principals.list() }));
      } catch (error) { res.writeHead(500); res.end(String(error)); }
      return;
    }
    // Ada's lines after the newest message, so what was asked before them is older than the window a conversation opens with
    // (INV-2739); and taken out again, so the walk goes on with the conversation it had.
    if (req.url?.startsWith("/walk/filler")) {
      const path = registry.transcriptPathFor(ada.id), n = Number(new URL(req.url, modelUrl).searchParams.get("n") ?? "0");
      if (req.url.startsWith("/walk/filler-remove")) {
        const kept = readFileSync(path, "utf8").split("\n").filter(line => line !== "" && !line.includes('"turnId":"walk-filler"'));
        writeFileSync(`${path}.walk`, kept.map(line => `${line}\n`).join("")); renameSync(`${path}.walk`, path);
      } else for (let i = 0; i < n; i++) registry.appendTranscript(ada.id, { role: "assistant", text: `(${i + 1})`, at: new Date().toISOString(), turnId: "walk-filler" });
      res.writeHead(200, { "content-type": "application/json" }); res.end("{}");
      return;
    }
    const body = JSON.parse(raw || "{}");
    // What was said, without the host's context beside it: the task board there holds the titles of other requests.
    if (Array.isArray(body.messages)) body.messages = saidIn(body.messages);
    // Only the newest user message. The phrase stays in history after the turn, and a later turn must still be answered.
    if (latestUserText(body).includes(WORDS[lang].modelAuth)) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ type: "error", error: { type: "authentication_error", message: "Authentication failed" } }));
      return;
    }
    if (latestUserText(body).includes(WORDS[lang].modelConnect)) { res.destroy(); return; }
    const ready = latestUserText(body).includes(WORDS[lang].stopPeer) ? stopPeer : Promise.resolve();
    ready.then(() => answer(body)).then(blocks => { if (!res.destroyed) respond(res, body, blocks); }, error => { res.writeHead(500); res.end(String(error)); });
  });
});
await new Promise<void>(r => model.listen(0, "127.0.0.1", r));
const modelUrl = `http://127.0.0.1:${(model.address() as AddressInfo).port}`;
process.env.WALK_MODEL_KEY = "not-a-real-key";
const provider = { ...resolveProviderPreset("anthropic")!, label: "Scripted", model: "walk", keyEnv: "WALK_MODEL_KEY", baseUrl: modelUrl };
// A failed call reserves this model's whole window. Unpriced, four of those cross the wake's token line and the turn
// hands back as spend, so the dropped-connection step never reaches the host note. A small rate keeps the four holds
// under the money line. Successful answers report 10 tokens, so the rest of the walk is unchanged.
const configFile = join(agentboxHome(), "config.json");
{
  const prior = existsSync(configFile) ? JSON.parse(readFileSync(configFile, "utf8")) as { rates?: Record<string, unknown> } : {};
  writeFileSync(configFile, JSON.stringify({ ...prior, rates: { ...prior.rates, walk: { inputPerM: 0.1, outputPerM: 0.1 } } }) + "\n");
}

// The sandbox: every call answers at once, except the report's steps, which take long enough to be seen and stopped. A file put
// in it is kept, so the agent can read what it was given and the page can show it (INV-2492).
const files = new Map<string, string>();
const kept: Record<string, unknown> = {
  jobs: async () => ({ jobs: [] }), // nothing runs in the background here: what pausing an agent asks before it stops any (INV-2646)
  uploadFile: async (path: string, base64: string) => { files.set(path, base64); return { path, size: base64.length }; },
  writeFile: async (path: string, content: string) => {
    files.set(path, Buffer.from(content).toString("base64"));
    if (/\/resume-\d+\.txt$/.test(path)) resumeDraftWrites.set(path, (resumeDraftWrites.get(path) ?? 0) + 1);
    return { path, size: Buffer.byteLength(content) };
  },
  // In parts, as the page's files go (boxd upload-part.ts): appended in order, named on the last.
  uploadPart: async (part: { path: string; id: string; offset: number; base64?: string; done?: boolean; abort?: boolean }) => {
    const key = `${part.path}.${part.id}.part`, had = Buffer.from(files.get(key) ?? "", "base64");
    if (part.abort === true) { files.delete(key); return { path: part.path, size: 0 }; }
    if (part.offset !== had.length) throw new Error(`part at ${part.offset} refused`);
    const now = Buffer.concat([had, Buffer.from(part.base64 ?? "", "base64")]).toString("base64");
    if (part.done === true) { files.delete(key); files.set(part.path, now); } else files.set(key, now);
    return { path: part.path, size: Buffer.from(now, "base64").length };
  },
  listDir: async (dir: string) => {
    const children = new Map<string, string>();
    for (const path of files.keys()) {
      if (!path.startsWith(`${dir}/`)) continue;
      const [name, ...rest] = path.slice(dir.length + 1).split("/");
      const type = rest.length > 0 ? "directory" : "file";
      if (children.get(name!) !== "directory") children.set(name!, type);
    }
    return { path: dir, entries: [...children].map(([name, type]) => ({ name, type, size: 1 })), work_only: true };
  },
  readFile: async (path: string) => {
    // The step Send now waits on lasts until the walk has pressed it and seen the wait named (INV-3384): a fixed four
    // seconds ran out on a loaded runner before the press, the messages were taken in as usual and nothing was left to press.
    // The cap only keeps a walk that broke before releasing it from hanging.
    if (path === "/work/annual.txt") await Promise.race([annualRead, new Promise(resolve => setTimeout(resolve, 60_000))]);
    if (/\/resume-(?:\d+|delivery)\.txt$/.test(path) && !files.has(path)) throw new Error("file does not exist");
    if ((path.endsWith("/SKILL.md") || path.endsWith("/skill.yaml")) && !files.has(path)) throw new Error(`/fs/read: ENOENT: no such file or directory, open '${path}'`);
    const content = Buffer.from(files.get(path) ?? "", "base64").toString("utf8");
    return { path, content, total_lines: content.split("\n").length, truncated: false };
  },
  downloadFile: async (path: string) => {
    if (path.endsWith("/SKILL.md") && !files.has(path)) throw new Error("file not found");
    if (path.endsWith("/access-denied-47.txt")) throw new Error("permission denied");
    return { path, size: 0, media_type: "text/plain", base64: files.get(path) ?? "" };
  },
};
const fakeBox = new Proxy({} as Record<string, unknown>, {
  get: (_t, name) => name === "then" ? undefined
    : typeof name === "string" && name in kept ? kept[name]
    : name === "exec" ? async (command: string, options: { env?: Record<string, string> } = {}) => {
      await new Promise(r => setTimeout(r, command.includes("--all") ? 7000 : command.includes("report.py") ? 1800 : 10));
      // What it was given, printed back as a careless CLI would (INV-2496): the host must turn it into the secret's name.
      const given = Object.entries(options.env ?? {}).map(([name, value]) => `\n${name}=${value}`).join("");
      return { exit_code: 0, stdout: `(ran) ${command}${given}`, stderr: "" };
    }
    : async () => ({}),
});
const boxProvisioner = { kind: "attached", label: "walk box", boxName: "walk-box", endpoint: async () => ({ url: "http://127.0.0.1:9", token: "walk" }), connect: async () => fakeBox };
let base = "";
const stop = await startWebServer({
  port: 0, host: "127.0.0.1", useBox: true, boxProvisioner, token: "walk", provider, shellToken: "walk-shell", desktop: true,
  onLog: (line: string) => process.stderr.write(line + "\n"), onReady: (url: string) => { base = url; },
});
personalRosterFile = readFileSync(principalsPath(), "utf8");
const attach = existsSync(join(root, "src/web/next-attach-ui.ts")); // a file can be given in the conversation (INV-2492)
const ask = existsSync(join(root, "src/web/next-ask-ui.ts")); // one card for secrets and settings (INV-2496)
const keptLimit = existsSync(join(root, "src/host/kept-limit.ts")); // the kept files' limit (INV-2769)
const memberWaits = existsSync(join(root, "src/web/member-waits.ts"));
process.stdout.write(JSON.stringify({ base, agent: ada.id, model: modelUrl, folder, lab, attach, ask, keptLimit, hostWork, events, closing, nudged, nobodysWait, expiredRoutine, linkedSignIn, unsentReply, budgetPrompt, stopPrompt, resumePrompt, memberWaits, memberPrompt, closeWaits }) + "\n");
process.on("SIGTERM", () => { stop(); model.close(); process.exit(); });
