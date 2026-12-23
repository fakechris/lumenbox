// PROTOTYPE (INV-3508), scheme B2 — not for merge. The control facts as rows found by identity: a request,
// its delegations, the messages kept for each agent, and what is owed to the outside after a commit. Every operation is one
// transaction that touches the rows it names and nothing else; what the rest of the process may see is returned after COMMIT.
import { DatabaseSync, type StatementSync } from "node:sqlite";

export class Stale extends Error {}
export type Published = { kind: "wake"; agent: string; seq: number } | { kind: "request"; id: string; status: string };

const cutAfter = Number(process.env.PROTO_CUT_AFTER ?? 0), cutAtCommit = Number(process.env.PROTO_CUT_AT_COMMIT ?? 0);
export class ControlStore {
  readonly db: DatabaseSync;
  private readonly statements = new Map<string, StatementSync>();
  private writes = 0;
  private commits = 0;
  private inside = false;
  readonly txnMs: number[] = [];
  constructor(path: string, synchronous: "FULL" | "NORMAL" = "FULL") {
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA busy_timeout=2000; PRAGMA journal_mode=WAL; PRAGMA synchronous=${synchronous};
      CREATE TABLE IF NOT EXISTS requests (id TEXT PRIMARY KEY, owner TEXT NOT NULL, conversation TEXT NOT NULL, principal TEXT, status TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL, archived INTEGER NOT NULL DEFAULT 0);
      CREATE INDEX IF NOT EXISTS requests_unarchived ON requests(at) WHERE archived <> 1 AND status IN ('answered', 'cancelled');
      CREATE INDEX IF NOT EXISTS requests_live ON requests(owner, conversation) WHERE status IN ('working', 'waiting');
      CREATE TABLE IF NOT EXISTS delegations (id TEXT PRIMARY KEY, request TEXT NOT NULL, asker TEXT NOT NULL, asked TEXT NOT NULL, state TEXT NOT NULL, result TEXT);
      CREATE INDEX IF NOT EXISTS delegations_request ON delegations(request);
      CREATE INDEX IF NOT EXISTS delegations_result ON delegations(result) WHERE result IS NOT NULL;
      CREATE INDEX IF NOT EXISTS delegations_open ON delegations(request, asked) WHERE state = 'open';
      CREATE TABLE IF NOT EXISTS inbox (seq INTEGER PRIMARY KEY AUTOINCREMENT, agent TEXT NOT NULL, message TEXT NOT NULL, request TEXT, kind TEXT NOT NULL, state TEXT NOT NULL, why TEXT, body TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS inbox_pending ON inbox(agent, seq) WHERE state = 'pending';
      CREATE INDEX IF NOT EXISTS inbox_message ON inbox(message);
      CREATE INDEX IF NOT EXISTS inbox_of_request ON inbox(request);`);
  }
  private q(sql: string): StatementSync { let s = this.statements.get(sql); if (!s) this.statements.set(sql, s = this.db.prepare(sql)); return s; }
  private write(sql: string, ...args: (string | number | null)[]) {
    const result = this.q(sql).run(...args);
    this.writes += 1;
    if (cutAfter > 0 && this.writes === cutAfter) process.kill(process.pid, "SIGKILL");
    return result;
  }
  get written(): number { return this.writes; }
  /** All or nothing. What it returns is what may be published, and only after it returned. */
  tx<T>(run: () => T): T {
    const s = performance.now();
    if (!this.inside) this.db.exec("BEGIN IMMEDIATE");
    if (this.inside) return run();
    this.inside = true;
    let value: T;
    try { value = run(); this.db.exec("COMMIT"); }
    catch (error) { try { this.db.exec("ROLLBACK"); } catch { /* the failed statement already ended it */ } throw error; }
    finally { this.inside = false; }
    this.commits += 1;
    if (cutAtCommit > 0 && this.commits === cutAtCommit) process.kill(process.pid, "SIGKILL");
    this.txnMs.push(performance.now() - s);
    return value;
  }
  private keep(agent: string, message: string, request: string | null, kind: string, body: string, state = "pending", why: string | null = null): number {
    return Number(this.write("INSERT INTO inbox (agent, message, request, kind, state, why, body, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", agent, message, request, kind, state, why, body, Date.now()).lastInsertRowid);
  }
  private request(id: string) { return this.q("SELECT id, owner, conversation, status, version FROM requests WHERE id = ?").get(id) as { id: string; owner: string; conversation: string; status: string; version: number } | undefined; }
  /** Only an open request changes: what ended stays as it ended, whoever asks and whenever. False when nothing changed. */
  private touch(id: string, status?: string): boolean {
    return Number(this.write(status ? "UPDATE requests SET status = ?, version = version + 1 WHERE id = ? AND status IN ('working', 'waiting')"
      : "UPDATE requests SET version = version + ? WHERE id = ? AND status IN ('working', 'waiting')", status ?? 1, id).changes) > 0;
  }

  /** Operation 1. A person's message: the request and the kept message together; the same message id again changes nothing. */
  person(agent: string, conversation: string, message: string, principal: string, text: string): { request: string; seq: number; duplicate: boolean; publish: Published[] } {
    return this.tx(() => {
      if (this.request(message)) {
        const had = this.q("SELECT seq FROM inbox WHERE message = ? AND kind = 'person'").get(message) as { seq: number } | undefined;
        return { request: message, seq: had?.seq ?? 0, duplicate: true, publish: [] };
      }
      this.write("INSERT INTO requests (id, owner, conversation, principal, status, at) VALUES (?, ?, ?, ?, 'working', ?)", message, agent, conversation, principal, Date.now());
      const seq = this.keep(agent, message, message, "person", text);
      return { request: message, seq, duplicate: false, publish: [{ kind: "request", id: message, status: "working" }, { kind: "wake", agent, seq }] };
    });
  }
  /** Operation 6. Asking a colleague: membership, the delegation and the kept ask together. `seen` is the version the asker decided on. */
  ask(request: string, asker: string, asked: string, id: string, text: string, seen?: number): { seq: number; publish: Published[] } {
    return this.tx(() => {
      const work = this.request(request);
      if (!work || (work.status !== "working" && work.status !== "waiting")) throw new Error("the request is not open");
      if (seen !== undefined && seen !== work.version) throw new Stale("the request changed since it was read");
      if (asker !== work.owner && !this.q("SELECT 1 FROM delegations WHERE request = ? AND asked = ? AND state = 'open'").get(request, asker)) throw new Error("not part of this request");
      this.write("INSERT INTO delegations (id, request, asker, asked, state) VALUES (?, ?, ?, ?, 'open')", id, request, asker, asked);
      const seq = this.keep(asked, id, request, "ask", text);
      this.touch(request, "waiting");
      return { seq, publish: [{ kind: "request", id: request, status: "waiting" }, { kind: "wake", agent: asked, seq }] };
    });
  }
  /** Operation 7. A result comes back: found by the delegation's id, verified against who was asked, kept, the delegation settled.
   *  A request that has ended keeps the result as a notice that starts nothing. */
  answer(delegation: string, from: string, id: string, text: string): { seq: number; how: "work" | "notice" | "duplicate"; publish: Published[] } {
    return this.tx(() => {
      const row = this.q("SELECT request, asker, asked, state, result FROM delegations WHERE id = ?").get(delegation) as { request: string; asker: string; asked: string; state: string; result: string | null } | undefined;
      if (!row || row.asked !== from) throw new Error("no such delegation for this agent");
      // A delegation is settled by a result, named by the result's own id. Where that result sits in a queue is another matter:
      // it may be queued again under a new number any number of times and is still the same result.
      if (row.result !== null) return { seq: Number((this.q("SELECT max(seq) AS seq FROM inbox WHERE message = ?").get(row.result) as { seq: number | null }).seq ?? 0), how: "duplicate" as const, publish: [] };
      const work = this.request(row.request)!, open = work.status === "working" || work.status === "waiting";
      const seq = this.keep(row.asker, id, row.request, open ? "result" : "notice", text, open ? "pending" : "noticed");
      this.write("UPDATE delegations SET state = ?, result = ? WHERE id = ?", open ? "returned" : "late", id, delegation);
      // Content that arrives after the request's contents left is content again: marked, so the next pass takes it too.
      if (!open) { this.q("UPDATE requests SET archived = 2 WHERE id = ? AND archived = 1").run(row.request); return { seq, how: "notice" as const, publish: [] }; }
      const left = (this.q("SELECT count(*) AS n FROM delegations WHERE request = ? AND state = 'open'").get(row.request) as { n: number }).n;
      this.touch(row.request, left === 0 ? "working" : undefined);
      return { seq, how: "work" as const, publish: [...(left === 0 ? [{ kind: "request" as const, id: row.request, status: "working" }] : []), { kind: "wake" as const, agent: row.asker, seq }] };
    });
  }
  /** A turn took its messages. */
  start(seqs: readonly number[]): void { this.tx(() => { for (const seq of seqs) this.write("UPDATE inbox SET state = 'started' WHERE seq = ? AND state = 'pending'", seq); }); }
  /** Operation 9. Queued again under a new number: the new row and the close of the old one together. */
  requeue(seq: number): number | undefined {
    return this.tx(() => {
      const row = this.q("SELECT agent, message, request, kind, body FROM inbox WHERE seq = ? AND state = 'pending'").get(seq) as { agent: string; message: string; request: string | null; kind: string; body: string } | undefined;
      if (!row) return undefined;
      const again = this.keep(row.agent, row.message, row.request, row.kind, row.body);
      this.write("UPDATE inbox SET state = 'dropped', why = ? WHERE seq = ?", `requeued as ${again}`, seq);
      return again;
    });
  }
  /** The request is answered: what was still asked of others ends with it, and a result that comes later is a notice. */
  finish(request: string): Published[] {
    return this.tx(() => {
      if (!this.touch(request, "answered")) return [];
      this.write("UPDATE delegations SET state = 'request-ended' WHERE request = ? AND state = 'open'", request);
      this.write("UPDATE inbox SET state = 'dropped', why = 'request ended' WHERE request = ? AND state = 'pending' AND kind = 'ask'", request);
      return [{ kind: "request" as const, id: request, status: "answered" }];
    });
  }
  /** Stop: the request, its open delegations and what is still queued for it, together. */
  stop(request: string): Published[] {
    return this.tx(() => {
      if (!this.touch(request, "cancelled")) return [];
      this.write("UPDATE delegations SET state = 'request-cancelled' WHERE request = ? AND state = 'open'", request);
      // A result that came back and was not read yet did come back: the stop starts nothing with it and keeps it, as a notice.
      this.write("UPDATE inbox SET state = 'noticed', why = 'request stopped' WHERE request = ? AND state = 'pending' AND kind = 'result'", request);
      this.write("UPDATE inbox SET state = 'dropped', why = 'request stopped' WHERE request = ? AND state = 'pending'", request);
      return [{ kind: "request" as const, id: request, status: "cancelled" }];
    });
  }
  // Reads, each by an index.
  live(owner: string, conversation = "main") { return this.q("SELECT id, status, version FROM requests WHERE owner = ? AND conversation = ? AND status IN ('working', 'waiting')").all(owner, conversation) as { id: string; status: string; version: number }[]; }
  pending(agent: string) { return this.q("SELECT seq, message, request, kind FROM inbox WHERE agent = ? AND state = 'pending' ORDER BY seq").all(agent) as { seq: number; message: string; request: string | null; kind: string }[]; }
  allLive() { return this.q("SELECT id, owner, status FROM requests WHERE status IN ('working', 'waiting')").all() as { id: string; owner: string; status: string }[]; }
  /** Closed requests older than `before`: the message contents leave, a bounded batch per transaction. What identifies the
   *  work stays — the request with how it ended, each delegation with how it was settled — so a replayed message or result
   *  is still recognised as already dealt with. When those may go too is a retention decision, not made here. */
  archive(before: number, batch: number): number {
    return this.tx(() => {
      const ids = (this.q("SELECT id FROM requests r WHERE archived <> 1 AND status IN ('answered', 'cancelled') AND at < ? AND NOT EXISTS (SELECT 1 FROM inbox i WHERE i.request = r.id AND i.state = 'pending') ORDER BY at LIMIT ?").all(before, batch) as { id: string }[]).map(row => row.id);
      for (const id of ids) {
        this.q("DELETE FROM inbox WHERE request = ?").run(id);
        this.q("UPDATE requests SET archived = 1 WHERE id = ?").run(id);
      }
      return ids.length;
    });
  }
  /** What a process starting on this store must say: every open request as it stands and every message still waiting.
   *  It is read from the committed rows, so a process that died after a commit and before saying so loses nothing. */
  republish(): Published[] {
    return [...this.allLive().map(row => ({ kind: "request" as const, id: row.id, status: row.status })),
      ...(this.q("SELECT agent, seq FROM inbox WHERE state = 'pending' ORDER BY seq").all() as { agent: string; seq: number }[]).map(row => ({ kind: "wake" as const, agent: row.agent, seq: row.seq }))];
  }
  /** The rules every state of the store holds, live or seeded. A request whose contents were archived has no messages to check. */
  violations(): string[] {
    const problems: string[] = [];
    const rule = (text: string, sql: string) => { const bad = Number((this.db.prepare(`SELECT count(*) AS n FROM ${sql}`).get() as { n: number }).n); if (bad) problems.push(`${text} (${bad})`); };
    const kept = "EXISTS (SELECT 1 FROM requests r WHERE r.id = d.request AND r.archived = 0)";
    rule("a request with no person message kept", "requests r WHERE r.archived = 0 AND NOT EXISTS (SELECT 1 FROM inbox i WHERE i.message = r.id AND i.kind = 'person')");
    rule("a person message with no request", "inbox i WHERE i.kind = 'person' AND NOT EXISTS (SELECT 1 FROM requests r WHERE r.id = i.message)");
    rule("a delegation whose ask is not kept", `delegations d WHERE ${kept} AND NOT EXISTS (SELECT 1 FROM inbox i WHERE i.message = d.id AND i.kind = 'ask')`);
    rule("an ask with no delegation", "inbox i WHERE i.kind = 'ask' AND NOT EXISTS (SELECT 1 FROM delegations d WHERE d.id = i.message)");
    rule("a delegation of a request that does not exist", "delegations d WHERE NOT EXISTS (SELECT 1 FROM requests r WHERE r.id = d.request)");
    rule("settled by a result that is not kept", `delegations d WHERE d.state IN ('returned', 'late') AND ${kept} AND NOT EXISTS (SELECT 1 FROM inbox i WHERE i.message = d.result AND i.request = d.request AND i.kind IN ('result', 'notice') AND i.state != 'dropped')`);
    rule("returned or late with no result named", "delegations d WHERE d.state IN ('returned', 'late') AND d.result IS NULL");
    rule("a result kept, no delegation settled by it", "inbox i WHERE i.kind IN ('result', 'notice') AND NOT EXISTS (SELECT 1 FROM delegations d WHERE d.result = i.message)");
    rule("an ended request with something still queued or open", "requests r WHERE r.status IN ('cancelled', 'answered') AND (EXISTS (SELECT 1 FROM inbox i WHERE i.request = r.id AND i.state = 'pending' AND (i.kind = 'ask' OR r.status = 'cancelled')) OR EXISTS (SELECT 1 FROM delegations d WHERE d.request = r.id AND d.state = 'open'))");
    rule("a result of a stopped request queued as work", "inbox i JOIN requests r ON r.id = i.request WHERE r.status = 'cancelled' AND i.kind = 'result' AND i.state = 'pending'");
    rule("one message pending twice", "(SELECT message FROM inbox WHERE state = 'pending' GROUP BY message, agent HAVING count(*) > 1)");
    rule("a request in a state that does not exist", "requests WHERE status NOT IN ('working', 'waiting', 'answered', 'cancelled')");
    return problems;
  }
  /** History that is over: n answered requests, each with the person's message, one ask, and the result its delegation was settled by. */
  seed(n: number): void {
    const now = Date.now() - 86_400_000, body = "x".repeat(200);
    for (let at = 0; at < n; at += 50_000) this.tx(() => {
      for (let i = at; i < Math.min(n, at + 50_000); i += 1) {
        const id = `h${i}`, owner = `a${i % 100}`;
        this.q("INSERT INTO requests (id, owner, conversation, principal, status, version, at) VALUES (?, ?, 'main', 'p', 'answered', 3, ?)").run(id, owner, now);
        this.q("INSERT INTO inbox (agent, message, request, kind, state, body, at) VALUES (?, ?, ?, 'person', 'started', ?, ?)").run(owner, id, id, body, now);
        this.q("INSERT INTO inbox (agent, message, request, kind, state, body, at) VALUES ('bo', ?, ?, 'ask', 'started', ?, ?)").run(`d${i}`, id, body, now);
        this.q("INSERT INTO inbox (agent, message, request, kind, state, body, at) VALUES (?, ?, ?, 'result', 'started', ?, ?)").run(owner, `r${i}`, id, body, now);
        this.q("INSERT INTO delegations (id, request, asker, asked, state, result) VALUES (?, ?, ?, 'bo', 'returned', ?)").run(`d${i}`, id, owner, `r${i}`);
      }
    });
  }
}
