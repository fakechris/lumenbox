// PROTOTYPE (INV-3508), scheme B2.
//   node --experimental-transform-types proto/b2-bench.ts <dir> seed <history>
//   node ... proto/b2-bench.ts <dir> open
//   node ... proto/b2-bench.ts <dir> agents <n> [inline|worker] [archive]
//   node ... proto/b2-bench.ts <dir> step <person|ask|answer|stop|late|requeue|check>      (PROTO_CUT_AFTER cuts after the n-th write)
import { join } from "node:path";
import { existsSync, statSync } from "node:fs";
import { Worker } from "node:worker_threads";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { ControlStore, type Published } from "./b2-store.ts";

const [dir, phase, arg, where = "inline", extra] = process.argv.slice(2) as [string, string, string?, string?, string?];
const path = join(dir, "control.db"), mb = (file: string) => existsSync(file) ? Number((statSync(file).size / 1e6).toFixed(1)) : 0;
const q = (list: number[], p: number) => list.length ? Number([...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(p * list.length))]!.toFixed(2)) : 0;
const three = (list: number[]) => ({ p50: q(list, 0.5), p99: q(list, 0.99), max: q(list, 1) });
const t0 = performance.now();

if (phase === "seed") {
  const store = new ControlStore(path);
  store.seed(Number(arg));
  store.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  console.log(JSON.stringify({ history: Number(arg), messages: Number(arg) * 3, seedMs: Math.round(performance.now() - t0), dbMB: mb(path) }));
} else if (phase === "open") {
  const store = new ControlStore(path), opened = performance.now() - t0;
  const live = store.allLive().length, s = performance.now(); store.pending("a1"); store.live("a1");
  console.log(JSON.stringify({ coldStartMs: Number((performance.now() - t0).toFixed(1)), openMs: Number(opened.toFixed(1)), liveRequests: live, oneAgentQueryMs: Number((performance.now() - s).toFixed(2)), rssMB: Math.round(process.memoryUsage().rss / 1e6) }));
} else if (phase === "agents") {
  const n = Number(arg ?? 10), rounds = Number(process.env.PROTO_ROUNDS ?? 8), period = 1000;
  type Api = { [K in "person" | "ask" | "answer" | "start" | "finish" | "live" | "archive"]: (...args: unknown[]) => Promise<any> };
  const workerQueueMs: number[] = [], workerRunMs: number[] = [];
  let api: Api, txn: () => Promise<number[]>, close: () => Promise<unknown> = async () => {};
  if (where === "worker") {
    const worker = new Worker(new URL("./b2-worker.ts", import.meta.url), { workerData: { path, synchronous: "FULL" }, execArgv: ["--experimental-transform-types", "--no-warnings"] });
    const waiting = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>(); let next = 0;
    worker.on("message", ({ id, value, error, waited, ran }) => { const w = waiting.get(id)!; waiting.delete(id); workerQueueMs.push(waited); workerRunMs.push(ran); error ? w.reject(new Error(error)) : w.resolve(value); });
    const call = (op: string) => (...args: unknown[]) => new Promise<any>((resolve, reject) => { waiting.set(next, { resolve, reject }); worker.postMessage({ id: next++, op, args, sent: performance.timeOrigin + performance.now() }); });
    api = Object.fromEntries(["person", "ask", "answer", "start", "finish", "live", "archive"].map(op => [op, call(op)])) as Api;
    txn = call("txnMs"); close = () => worker.terminate();
    await api.live("a0");
  } else {
    const store = new ControlStore(path) as unknown as Record<string, (...a: unknown[]) => unknown>;
    api = Object.fromEntries(["person", "ask", "answer", "start", "finish", "live", "archive"].map(op => [op, async (...args: unknown[]) => store[op]!(...args)])) as Api;
    txn = async () => (store as unknown as ControlStore).txnMs;
  }
  // What the rest of the host is told, in order, and — when verifying — whether another connection already saw it committed.
  // A status told before its commit, never told, told out of order, or a missing wake each show as their own number.
  const verify = process.env.PROTO_VERIFY === "1", early = process.env.PROTO_EARLY === "1";
  const reader = verify ? new DatabaseSync(path, { readOnly: true }) : undefined;
  const statusOf = reader?.prepare("SELECT status FROM requests WHERE id = ?"), rowOf = reader?.prepare("SELECT agent FROM inbox WHERE seq = ?");
  const told = new Map<string, string[]>(), woken = new Set<number>(); let notCommitted = 0;
  const publish = (list: Published[]) => {
    for (const item of list) {
      if (item.kind === "request") {
        told.set(item.id, [...told.get(item.id) ?? [], item.status]);
        if (statusOf && (statusOf.get(item.id) as { status: string } | undefined)?.status !== item.status) notCommitted += 1;
      } else {
        woken.add(item.seq);
        if (rowOf && (rowOf.get(item.seq) as { agent: string } | undefined)?.agent !== item.agent) notCommitted += 1;
      }
    }
  };
  const waits: number[] = [], roundMs: number[] = [], queryMs: number[] = [], loop = monitorEventLoopDelay({ resolution: 5 });
  let done = 0, failed = 0, archived = 0, inflight = 0, stopArchive = false; const run = `${Date.now()}`, start = performance.now() + 100;
  // Archiving gives way: one small batch at a time, the next only when the last returned and no online operation is under way.
  const archiveNext = async (): Promise<void> => {
    while (!stopArchive) {
      if (inflight > 0) { await new Promise(r => setTimeout(r, 2)); continue; }
      const count = await api.archive(Date.now() - 3_600_000, 200); archived += count;
      await new Promise(r => setTimeout(r, count === 0 ? 200 : 1));
    }
  };
  if (extra === "archive") void archiveNext();
  loop.enable();
  await new Promise<void>(resolve => {
    for (let i = 0; i < n; i += 1) for (let k = 0; k < rounds; k += 1) {
      const due = start + (i * period) / n + k * period, agent = `a${i}`, id = `r-${run}-${i}-${k}`;
      setTimeout(async () => {
        const s = performance.now(); waits.push(Math.max(0, s - due)); inflight += 1;
        try {
          const asked = await api.person(agent, "main", id, "p", "Collect the quotes"); publish(asked.publish);
          await api.start([asked.seq]);
          const ask = await api.ask(id, agent, "bo", `d-${id}`, "the quotes"); publish(ask.publish);
          await api.start([ask.seq]);
          const back = await api.answer(`d-${id}`, "bo", `x-${id}`, "quotes are in"); publish(back.publish);
          await api.start([back.seq]);
          const qs = performance.now(); await api.live(agent); queryMs.push(performance.now() - qs);
          if (early) publish([{ kind: "request", id, status: "answered" }]);           // negative control: said before it is committed
          const ended = await api.finish(id); if (!early) publish(ended);
        } catch (error) { failed += 1; if (failed === 1) console.error("agents:", (error as Error).message.slice(0, 160)); }
        inflight -= 1; roundMs.push(performance.now() - s);
        if ((done += 1) === n * rounds) resolve();
      }, Math.max(0, due - performance.now()));
    }
  });
  loop.disable(); stopArchive = true;
  const took = performance.now() - start, txnMs = [...await txn()], memory = process.memoryUsage();
  await close();
  const check = new ControlStore(path), ids = `r-${run}-%`;
  const count = (sql: string) => Number((check.db.prepare(sql).get(ids) as { n: number }).n);
  const answered = count("SELECT count(*) AS n FROM requests WHERE id LIKE ? AND status = 'answered'");
  const wrong = count("SELECT count(*) AS n FROM requests r WHERE r.id LIKE ? AND (SELECT count(*) FROM delegations d WHERE d.request = r.id AND d.state = 'returned' AND EXISTS (SELECT 1 FROM inbox i WHERE i.message = d.result)) != 1");
  const left = count("SELECT count(*) AS n FROM inbox WHERE request LIKE ? AND state = 'pending'");
  const want = JSON.stringify(["working", "waiting", "working", "answered"]);
  const sequenceWrong = [...told.entries()].filter(([, list]) => JSON.stringify(list) !== want).length + (n * rounds - told.size);
  const seqs = new Set((check.db.prepare("SELECT seq FROM inbox WHERE request LIKE ?").all(ids) as { seq: number }[]).map(row => row.seq));
  const wakesMissing = [...seqs].filter(seq => !woken.has(seq)).length, wakesExtra = [...woken].filter(seq => !seqs.has(seq)).length;
  const walBefore = mb(path + "-wal"), cs = performance.now(); check.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  console.log(JSON.stringify({ scheme: "B2", where, archive: extra === "archive" ? archived : undefined, agents: n, rounds: n * rounds, donePerSec: Number((n * rounds * 1000 / took).toFixed(1)),
    roundMs: three(roundMs), queuedMs: three(waits), loopDelayMs: { p50: Number((loop.percentile(50) / 1e6).toFixed(2)), p99: Number((loop.percentile(99) / 1e6).toFixed(2)), max: Number((loop.max / 1e6).toFixed(2)) },
    txnMs: three(txnMs), liveQueryMs: three(queryMs), failed, missing: n * rounds - answered, wrong, leftPending: left, violations: process.env.PROTO_SKIP_RULES ? "checked once at the end" : check.violations().length,
    published: { verified: verify, notYetCommitted: verify ? notCommitted : undefined, sequenceWrong, wakesMissing, wakesExtra },
    worker: where === "worker" ? { queueMs: three(workerQueueMs), runMs: three(workerRunMs) } : undefined,
    rssMB: Math.round(memory.rss / 1e6), heapMB: Math.round(memory.heapUsed / 1e6), walMB: walBefore, checkpointMs: Number((performance.now() - cs).toFixed(1)), dbMB: mb(path) }));
  process.exit(0);
} else if (phase === "step") {
  const store = new ControlStore(path), before = store.written;
  if (arg === "person") store.person("ada", "main", "m1", "p", "Collect the quotes");
  else if (arg === "ask") store.ask("m1", "ada", "bo", "d1", "the quotes");
  else if (arg === "answer" || arg === "late") store.answer("d1", "bo", "x1", "quotes are in");
  else if (arg === "stop") store.stop("m1");
  else if (arg === "requeue") store.requeue(store.pending("bo")[0]!.seq);
  else if (arg === "check") {
    const problems = store.violations();
    const state = store.db.prepare("SELECT (SELECT group_concat(id || ':' || status) FROM requests) AS requests, (SELECT group_concat(id || ':' || state) FROM delegations) AS delegations, (SELECT group_concat(agent || ':' || kind || ':' || state) FROM inbox) AS inbox").get();
    console.log(JSON.stringify({ problems, state, republish: store.republish() })); process.exit(0);
  }
  else if (arg === "finish") store.finish("m1");
  console.log(JSON.stringify({ step: arg, writes: store.written - before }));
}
