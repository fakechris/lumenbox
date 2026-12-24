// PROTOTYPE (INV-3508). One step of a scenario in its own process, so a cut is a real process death.
//   node --experimental-transform-types proto/step.ts <A|B|Bn> <dir> <setup|ask|answer|stop|recover|bench> [n]
import { join } from "node:path";
import { statSync, existsSync, readdirSync } from "node:fs";
import { AgentBus } from "../src/agents/bus.ts";
import { Inbox } from "../src/agents/inbox.ts";
import { WorkAttention } from "../src/agents/work-attention.ts";
import { TaskStore } from "../src/host/tasks.ts";
import { controlDb, openControlStore, reloaded, stats, unfenced } from "../src/host/control-store.ts";
import { openControlRows, RowInbox, RowRoots } from "../src/host/control-rows.ts";
import { transaction } from "../src/host/control-store.ts";
import { TurnCustody } from "../src/agents/turn-custody.ts";
import { personRoot } from "../src/agents/principal-root.ts";
import { writeFileSync } from "node:fs";
import { monitorEventLoopDelay } from "node:perf_hooks";
import type { InboundMessage } from "../src/agents/admitted-message.ts";

const [mode, dir, phase, arg] = process.argv.slice(2) as [string, string, string, string?];
const tasksPath = join(dir, "tasks.jsonl"), inboxPath = join(dir, "inbox.jsonl");
const t0 = performance.now();
// A: files. B: one store, FULL. Bn: NORMAL. Bu: B without the version check.
// R: the same bus and attention, their facts in rows found by identity (no task cards in this mode).
const rows = mode === "R";
if (mode !== "A") openControlStore(join(dir, "control.db"), rows ? [] : [tasksPath, inboxPath], mode === "Bn" ? "NORMAL" : "FULL", Number(process.env.PROTO_BUSY_MS ?? 0));
if (mode === "Bu") unfenced();
if (rows) openControlRows();
if (mode === "Bf") controlDb()!.exec("PRAGMA fullfsync=1");
const registry = { tryGet: (id: string) => ({ id, profile: { name: id } }), has: () => false };
function build() {
  const tasks = new TaskStore(rows ? null as never : tasksPath), focus = new WorkAttention(undefined, undefined, rows ? new RowRoots() : tasks.workRoots), inbox = rows ? new RowInbox<InboundMessage>() : new Inbox<InboundMessage>(inboxPath);
  const bus = new AgentBus(registry as never, async () => undefined as never, () => {}, inbox, false, undefined, focus, rows ? undefined : tasks.workRoots.admission(focus));
  bus.holdUntil = new Promise<void>(() => {});
  return { tasks, focus, inbox, bus };
}
let { tasks, focus, inbox, bus } = build();
const loaded = performance.now() - t0;
const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const person = (id: string): InboundMessage => ({ id, admissionKind: "person", fromId: "user", fromName: "Mia", principalId: "p", text: "Collect the quotes", priority: false, receivedAt: new Date().toISOString(), conversation: "main" });
const begin = (id: string, agent = "ada") => rows ? focus.begin(agent, "main", [person(id)])! : focus.begin(agent, "main", [(tasks.workRoots.prepare(agent, person(id) as never, focus) as { message: InboundMessage }).message])!;
const current = () => focus.all().find(work => work.owner === "ada" && work.status !== "answered")!;
const pendingRows = () => inbox.pending().map(row => row.message);

function snapshot() {
  // The request by its id: one that has ended is not held in memory when the store finds it by id.
  const works = [focus.byId("m1")].filter(work => work !== undefined).map(work => ({ id: work.id, status: work.status, peers: [...work.peers].sort(),
    delegations: (work.delegations ?? []).map(item => ({ id: item.id, to: item.to, why: item.settled?.why ?? "open", ref: item.settled?.ref, ...(item.awaited === false ? { notice: true, reading: item.reading === true, turn: item.turn } : {}) })),
    jobs: (work.jobs ?? []).map(job => ({ id: job.id, delegation: job.delegation, receipt: job.receipt, taken: job.taken, turn: job.turn })) }));
  // What turns have taken, as the rows say it: the other half of every fact a taking writes on the request.
  const started = !controlDb() || mode !== "R" ? [] : (controlDb()!.prepare("SELECT message_id AS id, turn FROM inbox_rows WHERE state = 'started' ORDER BY seq").all() as { id: string; turn: string | null }[]).map(row => ({ ...row }));
  const rows = pendingRows().map(message => ({ id: message.id, from: message.fromId, work: message.work?.id, settles: message.settles?.delegations, noticeOf: message.noticeOf }));
  const all = inbox.pending().map(row => ({ agent: row.agentId, id: row.message.id, origin: row.message.origin }));
  return { works, rows, all, started, cards: tasks.list().length };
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
} else if (phase === "finish") focus.settle(focus.get("ada", "main")!, "answered");
else if (phase === "stop") transaction(() => bus.closeStopped(focus.cancel(focus.get("ada", "main")!, "user", "the person stopped it")));
else if (phase === "person" && rows) transaction(() => { const message = person("m1"); inbox.admit("ada", message); focus.begin("ada", "main", [message]); });
else if (phase === "person") bus.sendFromUser("ada", "Collect the quotes", { execution: personRoot("p"), principalId: "p", conversation: "main", messageId: "m1" } as never);
else if (phase === "late") console.error("late:", JSON.stringify(bus.deliverSystem("ada", "a result that arrives after the stop", "main", "m1")));
else if (phase === "notice") bus.send({ fromId: "ada", toId: "bo", text: "for your information", work: focus.get("ada", "main")!, expectResult: false });
else if (phase === "job") {
  // bo's turn t0 takes the ask and starts a job under it; the job ends and what came of it is kept for bo.
  bus.recover();
  const [asked] = bus.drain("bo", "main"); inbox.start([asked!.admission], "t0");
  focus.hold(asked!.work!, "j"); focus.release(asked!.work!, "j");
  bus.sendFromUser("bo", "exit 0", { conversation: "main", work: asked!.work, execution: { kind: "derived", source: "job", id: asked!.work!.id }, steerable: false, lane: "background", synthetic: true, origin: "host:jobs", jobBatch: { work: asked!.work, receipts: [{ jobId: "j", note: "exit 0" }] } } as never);
} else if (phase === "take") {
  // A turn takes what is waiting for bo: chosen, then started — the one commit this step is cut around.
  bus.recover();
  const taken = bus.drain("bo", "main");
  if (taken.length === 0) console.error("take: nothing was waiting");
  new TurnCustody(inbox, taken, () => "t1").consume();
} else if (phase === "resume") {
  // After a restart the host goes on with turn t1 as a new turn t2: the note that resumes it is kept, then taken.
  bus.recover();
  const seq = inbox.admit("bo", { id: "resume-t1", admissionKind: "host", fromId: "user", fromName: "user", text: "go on", priority: false, receivedAt: new Date().toISOString(), conversation: "main", synthetic: true, steerable: false, execution: { kind: "derived", source: "resume", id: "t1" }, resumeOf: { id: "t1", attempt: 2, workId: "m1", recoveryOwner: { kind: "person" } } } as never);
  focus.turnOpen("t2", "t1"); inbox.start([seq], "t2");
} else if (phase === "unresumed") { bus.recover(); focus.unresumed(() => false); }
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
  console.log(JSON.stringify({ mode, n, p50: q(0.5), p95: q(0.95), p99: q(0.99), max: q(1), bytes, appends: stats.appends() - before, commits: stats.commits, txnP50: Number(([...stats.txnMs].sort((x, y) => x - y)[Math.floor(stats.txnMs.length / 2)] ?? 0).toFixed(3)), txnP99: Number(([...stats.txnMs].sort((x, y) => x - y)[Math.floor(stats.txnMs.length * 0.99)] ?? 0).toFixed(3)) }));
  process.exit(0);
}
if (phase === "agents") {
  // N agents, each with its own request, each asking and being answered once a period: an open arrival, so a writer that
  // cannot keep up shows as a queue. One process, one writer.
  const n = Number(arg ?? 10), rounds = Number(process.env.PROTO_ROUNDS ?? 8), period = Number(process.env.PROTO_PERIOD_MS ?? 1000);
  const q = (list: number[], p: number) => list.length ? Number([...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(p * list.length))]!.toFixed(2)) : 0;
  const waits: number[] = [], rounds_ms: number[] = [], loop = monitorEventLoopDelay({ resolution: 5 });
  let done = 0, failed = 0; const start = performance.now() + 50;
  loop.enable();
  await new Promise<void>(resolve => {
    for (let i = 0; i < n; i += 1) for (let k = 0; k < rounds; k += 1) {
      const due = start + (i * period) / n + k * period, agent = `a${i}`;
      setTimeout(() => {
        const s = performance.now(); waits.push(Math.max(0, s - due));
        try {
          const stamp = begin(`r-${agent}-${k}`, agent);
          bus.send({ fromId: agent, toId: "bo", text: "the quotes", work: stamp });
          const asked = (focus as unknown as { live(w: unknown): { delegations?: { id: string }[] } | undefined }).live(stamp)!.delegations!.at(-1)!.id;
          bus.send({ fromId: "bo", toId: agent, text: "quotes are in", work: stamp, answering: [asked] });
          focus.settle(focus.get(agent, "main")!, "answered", "done");
        } catch (error) { failed += 1; if (failed === 1) console.error("agents:", (error as Error).message.slice(0, 160)); }
        rounds_ms.push(performance.now() - s);
        if ((done += 1) === n * rounds) resolve();
      }, Math.max(0, due - performance.now()));
    }
  });
  loop.disable();
  const took = performance.now() - start;
  // Read back by a fresh copy: every round's request answered, its one delegation settled by the answer.
  const held = focus.all().length, memory = process.memoryUsage();
  const fresh = rows ? (controlDb()!.prepare("SELECT record FROM work_rows WHERE id LIKE 'r-%'").all() as { record: string }[]).map(row => JSON.parse(row.record) as ReturnType<typeof focus.all>[number])
    : build().focus.all().filter(work => work.id.startsWith("r-"));
  const wrong = fresh.filter(work => work.status !== "answered" || work.delegations?.length !== 1 || work.delegations[0]!.settled?.why !== "returned").length;
  console.log(JSON.stringify({ mode, agents: n, rounds: n * rounds, offeredPerSec: Number((n * 1000 / period).toFixed(1)), donePerSec: Number((n * rounds * 1000 / took).toFixed(1)),
    roundMs: { p50: q(rounds_ms, 0.5), p99: q(rounds_ms, 0.99), max: q(rounds_ms, 1) }, queuedMs: { p50: q(waits, 0.5), p99: q(waits, 0.99), max: q(waits, 1) },
    loopDelayMs: { p50: Number((loop.percentile(50) / 1e6).toFixed(2)), p99: Number((loop.percentile(99) / 1e6).toFixed(2)), max: Number((loop.max / 1e6).toFixed(2)) },
    txnMs: { p50: q(stats.txnMs, 0.5), p99: q(stats.txnMs, 0.99), max: q(stats.txnMs, 1) }, failed, missing: n * rounds - fresh.length, wrong, busy: stats.busy, heldInMemory: held, resident: focus.resident(), rssMB: Math.round(memory.rss / 1e6), heapMB: Math.round(memory.heapUsed / 1e6) }));
  process.exit(0);
}
console.log(JSON.stringify({ phase, appends: stats.appends() - before, loadedMs: Number(loaded.toFixed(2)), ...(phase === "recover" || phase === "load" || phase === "noop" ? snapshot() : {}) }));
process.exit(0);
