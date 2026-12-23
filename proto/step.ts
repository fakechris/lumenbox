// PROTOTYPE (INV-3508). One step of a scenario in its own process, so a cut is a real process death.
//   node --experimental-transform-types proto/step.ts <A|B|Bn> <dir> <setup|ask|answer|stop|recover|bench> [n]
import { join } from "node:path";
import { statSync, existsSync, readdirSync } from "node:fs";
import { AgentBus } from "../src/agents/bus.ts";
import { Inbox } from "../src/agents/inbox.ts";
import { WorkAttention } from "../src/agents/work-attention.ts";
import { TaskStore } from "../src/host/tasks.ts";
import { openControlStore, stats } from "../src/host/control-store.ts";
import type { InboundMessage } from "../src/agents/admitted-message.ts";

const [mode, dir, phase, arg] = process.argv.slice(2) as [string, string, string, string?];
const tasksPath = join(dir, "tasks.jsonl"), inboxPath = join(dir, "inbox.jsonl");
const t0 = performance.now();
if (mode !== "A") openControlStore(join(dir, "control.db"), [tasksPath, inboxPath], mode === "Bn" ? "NORMAL" : "FULL");
const tasks = new TaskStore(tasksPath), focus = new WorkAttention(undefined, undefined, tasks.workRoots), inbox = new Inbox<InboundMessage>(inboxPath);
const registry = { tryGet: (id: string) => ({ id, profile: { name: id } }), has: () => false };
const bus = new AgentBus(registry as never, async () => undefined as never, () => {}, inbox, false, undefined, focus);
bus.holdUntil = new Promise<void>(() => {});
const loaded = performance.now() - t0;

const person = (id: string): InboundMessage => ({ id, admissionKind: "person", fromId: "user", fromName: "Mia", principalId: "p", text: "Collect the quotes", priority: false, receivedAt: new Date().toISOString(), conversation: "main" });
const begin = (id: string, agent = "ada") => focus.begin(agent, "main", [(tasks.workRoots.prepare(agent, person(id) as never, focus) as { message: InboundMessage }).message])!;
const current = () => focus.all().find(work => work.owner === "ada" && work.status !== "answered")!;
const pendingRows = () => inbox.pending().map(row => row.message);

function snapshot() {
  const works = focus.all().filter(work => work.owner === "ada").map(work => ({ id: work.id, status: work.status, peers: [...work.peers].sort(),
    delegations: (work.delegations ?? []).map(item => ({ id: item.id, to: item.to, why: item.settled?.why ?? "open", ref: item.settled?.ref })) }));
  const rows = pendingRows().map(message => ({ id: message.id, from: message.fromId, work: message.work?.id, settles: message.settles?.delegations, noticeOf: message.noticeOf }));
  return { works, rows };
}

const before = stats.appends();
if (phase === "setup") begin("m1");
else if (phase === "ask") {
  const out = bus.send({ fromId: "ada", toId: "bo", text: "the quotes", work: focus.get("ada", "main")! });
  if (!/^Recorded/.test(out)) console.error("ask:", out.slice(0, 80));
  focus.settle(focus.get("ada", "main")!, "waiting", "waiting for related work", "dependency");
} else if (phase === "answer") {
  const asked = pendingRows().find(message => message.fromId === "ada" && message.work);
  if (asked) { const out = bus.send({ fromId: "bo", toId: "ada", text: "quotes are in", work: asked.work!, answering: [asked.id] }); if (!/^Recorded/.test(out)) console.error("answer:", out.slice(0, 80)); }
  else console.error("answer: nothing was asked");
} else if (phase === "stop") focus.cancel(focus.get("ada", "main")!, "user", "the person stopped it");
else if (phase === "recover") { bus.recover(); bus.discardRevoked(); }
else if (phase === "bench") {
  const n = Number(arg ?? 100), times: number[] = [];
  for (let i = 0; i < n; i += 1) {
    const stamp = begin(`b${Date.now()}-${i}`, "ada");
    const s = performance.now();
    bus.send({ fromId: "ada", toId: "bo", text: "the quotes", work: stamp });
    const asked = pendingRows().at(-1)!;
    bus.send({ fromId: "bo", toId: "ada", text: "quotes are in", work: stamp, answering: [asked.id] });
    times.push(performance.now() - s);
    focus.settle(focus.get("ada", "main")!, "answered", "done");
  }
  times.sort((a, b) => a - b);
  const q = (p: number) => Number(times[Math.min(times.length - 1, Math.floor(p * times.length))]!.toFixed(3));
  const bytes = readdirSync(dir).filter(file => !file.endsWith(".archive")).reduce((sum, file) => sum + (existsSync(join(dir, file)) ? statSync(join(dir, file)).size : 0), 0);
  console.log(JSON.stringify({ mode, n, p50: q(0.5), p95: q(0.95), p99: q(0.99), max: q(1), bytes, appends: stats.appends() - before, commits: stats.commits }));
  process.exit(0);
}
console.log(JSON.stringify({ phase, appends: stats.appends() - before, loadedMs: Number(loaded.toFixed(2)), ...(phase === "recover" || phase === "load" ? snapshot() : {}) }));
process.exit(0);
