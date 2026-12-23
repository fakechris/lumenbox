// PROTOTYPE (INV-3508). One step of a scenario in its own process, so a cut is a real process death.
//   node --experimental-transform-types proto/step.ts <A|B|Bn> <dir> <setup|ask|answer|stop|recover|bench> [n]
import { join } from "node:path";
import { statSync, existsSync, readdirSync } from "node:fs";
import { AgentBus } from "../src/agents/bus.ts";
import { Inbox } from "../src/agents/inbox.ts";
import { WorkAttention } from "../src/agents/work-attention.ts";
import { TaskStore } from "../src/host/tasks.ts";
import { openControlStore, reloaded, stats, unfenced } from "../src/host/control-store.ts";
import { TurnCustody } from "../src/agents/turn-custody.ts";
import { personRoot } from "../src/agents/principal-root.ts";
import { writeFileSync } from "node:fs";
import type { InboundMessage } from "../src/agents/admitted-message.ts";

const [mode, dir, phase, arg] = process.argv.slice(2) as [string, string, string, string?];
const tasksPath = join(dir, "tasks.jsonl"), inboxPath = join(dir, "inbox.jsonl");
const t0 = performance.now();
// A: files. B: one store, FULL. Bn: NORMAL. Bu: B without the version check.
if (mode !== "A") openControlStore(join(dir, "control.db"), [tasksPath, inboxPath], mode === "Bn" ? "NORMAL" : "FULL", Number(process.env.PROTO_BUSY_MS ?? 0));
if (mode === "Bu") unfenced();
const registry = { tryGet: (id: string) => ({ id, profile: { name: id } }), has: () => false };
function build() {
  const tasks = new TaskStore(tasksPath), focus = new WorkAttention(undefined, undefined, tasks.workRoots), inbox = new Inbox<InboundMessage>(inboxPath);
  const bus = new AgentBus(registry as never, async () => undefined as never, () => {}, inbox, false, undefined, focus, tasks.workRoots.admission(focus));
  bus.holdUntil = new Promise<void>(() => {});
  return { tasks, focus, inbox, bus };
}
let { tasks, focus, inbox, bus } = build();
const loaded = performance.now() - t0;
const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const person = (id: string): InboundMessage => ({ id, admissionKind: "person", fromId: "user", fromName: "Mia", principalId: "p", text: "Collect the quotes", priority: false, receivedAt: new Date().toISOString(), conversation: "main" });
const begin = (id: string, agent = "ada") => focus.begin(agent, "main", [(tasks.workRoots.prepare(agent, person(id) as never, focus) as { message: InboundMessage }).message])!;
const current = () => focus.all().find(work => work.owner === "ada" && work.status !== "answered")!;
const pendingRows = () => inbox.pending().map(row => row.message);

function snapshot() {
  const works = focus.all().filter(work => work.owner === "ada").map(work => ({ id: work.id, status: work.status, peers: [...work.peers].sort(),
    delegations: (work.delegations ?? []).map(item => ({ id: item.id, to: item.to, why: item.settled?.why ?? "open", ref: item.settled?.ref })) }));
  const rows = pendingRows().map(message => ({ id: message.id, from: message.fromId, work: message.work?.id, settles: message.settles?.delegations, noticeOf: message.noticeOf }));
  const all = inbox.pending().map(row => ({ agent: row.agentId, id: row.message.id, origin: row.message.origin }));
  return { works, rows, all, cards: tasks.list().length };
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
else if (phase === "person") bus.sendFromUser("ada", "Collect the quotes", { execution: personRoot("p"), principalId: "p", conversation: "main", messageId: "m1" } as never);
else if (phase === "late") console.error("late:", JSON.stringify(bus.deliverSystem("ada", "a result that arrives after the stop", "main", focus.all().find(work => work.owner === "ada")!.id)));
else if (phase === "requeue") {
  // A side turn on bo's ask is interrupted for the person: its message is queued again under a new admission.
  const row = inbox.pending().find(item => item.agentId === "bo")!, inbound = [{ ...row.message, admission: row.seq }];
  (bus as unknown as { settle(...args: unknown[]): void }).settle({ id: "bo", profile: { name: "bo" } }, inbound, new TurnCustody(inbox, inbound), { how: "preempted" });
} else if (phase === "ask-fails") {
  // An ask that throws part way, then the same process goes on to its next save.
  let thrown = "";
  try { bus.send({ fromId: "ada", toId: "bo", text: "the quotes", work: focus.get("ada", "main")! }); } catch (error) { thrown = (error as Error).message; }
  const memory = snapshot().works;
  if (arg === "reload") { ({ tasks, focus, inbox, bus } = build()); reloaded(); }
  focus.settle(focus.get("ada", "main")!, "waiting", "waiting for related work", "dependency");
  console.log(JSON.stringify({ phase, thrown, memory }));
  process.exit(0);
} else if (phase === "ask-late") {
  // Loaded, then somebody else writes, then this copy writes.
  writeFileSync(join(dir, `${arg}.loaded`), "");
  while (!existsSync(join(dir, "go"))) sleep(20);
  let out = "";
  try { out = bus.send({ fromId: "ada", toId: arg!, text: "the totals", work: focus.get("ada", "main")! }).slice(0, 40); } catch (error) { out = `refused: ${(error as Error).message}`; }
  console.log(JSON.stringify({ phase, out }));
  process.exit(0);
}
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
console.log(JSON.stringify({ phase, appends: stats.appends() - before, loadedMs: Number(loaded.toFixed(2)), ...(phase === "recover" || phase === "load" || phase === "noop" ? snapshot() : {}) }));
process.exit(0);
