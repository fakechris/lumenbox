// PROTOTYPE (INV-3508), scheme B2 — not for merge. The control facts as rows found by identity: a request, its members,
// its delegations, the messages kept for each agent, and what is owed to the outside after a commit. Every operation is one
// transaction that touches the rows it names and nothing else; what the rest of the process may see is returned after COMMIT.
import { DatabaseSync, type StatementSync } from "node:sqlite";

export class Stale extends Error {}
export type Published = { kind: "wake"; agent: string; seq: number } | { kind: "request"; id: string; status: string };

const cutAfter = Number(process.env.PROTO_CUT_AFTER ?? 0);
export class ControlStore {
  readonly db: DatabaseSync;
  private readonly statements = new Map<string, StatementSync>();
  private writes = 0;
  readonly txnMs: number[] = [];
  constructor(path: string, synchronous: "FULL" | "NORMAL" = "FULL") {
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA busy_timeout=2000; PRAGMA journal_mode=WAL; PRAGMA synchronous=${synchronous};
      CREATE TABLE IF NOT EXISTS requests (id TEXT PRIMARY KEY, owner TEXT NOT NULL, conversation TEXT NOT NULL, principal TEXT, status TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS requests_age ON requests(at);
      CREATE INDEX IF NOT EXISTS requests_live ON requests(owner, conversation) WHERE status IN ('working', 'waiting');
      CREATE TABLE IF NOT EXISTS members (request TEXT NOT NULL, agent TEXT NOT NULL, PRIMARY KEY (request, agent)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS delegations (id TEXT PRIMARY KEY, request TEXT NOT NULL, asker TEXT NOT NULL, asked TEXT NOT NULL, state TEXT NOT NULL, result INTEGER);
      CREATE INDEX IF NOT EXISTS delegations_request ON delegations(request);
      CREATE TABLE IF NOT EXISTS inbox (seq INTEGER PRIMARY KEY AUTOINCREMENT, agent TEXT NOT NULL, message TEXT NOT NULL, request TEXT, kind TEXT NOT NULL, state TEXT NOT NULL, why TEXT, body TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS inbox_pending ON inbox(agent, seq) WHERE state = 'pending';
      CREATE INDEX IF NOT EXISTS inbox_message ON inbox(message);
      CREATE INDEX IF NOT EXISTS inbox_of_request ON inbox(request);
      CREATE TABLE IF NOT EXISTS outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, payload TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0);
      CREATE INDEX IF NOT EXISTS outbox_owed ON outbox(id) WHERE done = 0;`);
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
    this.db.exec("BEGIN IMMEDIATE");
    try { const value = run(); this.db.exec("COMMIT"); this.txnMs.push(performance.now() - s); return value; }
    catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }
  private keep(agent: string, message: string, request: string | null, kind: string, body: string, state = "pending", why: string | null = null): number {
    return Number(this.write("INSERT INTO inbox (agent, message, request, kind, state, why, body, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", agent, message, request, kind, state, why, body, Date.now()).lastInsertRowid);
  }
  private request(id: string) { return this.q("SELECT id, owner, conversation, status, version FROM requests WHERE id = ?").get(id) as { id: string; owner: string; conversation: string; status: string; version: number } | undefined; }
  private touch(id: string, status?: string) { this.write(status ? "UPDATE requests SET status = ?, version = version + 1 WHERE id = ?" : "UPDATE requests SET version = version + ? WHERE id = ?", status ?? 1, id); }

  /** Operation 1. A person's message: the request and the kept message together; the same message id again changes nothing. */
  person(agent: string, conversation: string, message: string, principal: string, text: string): { request: string; seq: number; duplicate: boolean; publish: Published[] } {
    return this.tx(() => {
      const had = this.q("SELECT seq, request FROM inbox WHERE message = ? AND kind = 'person'").get(message) as { seq: number; request: string } | undefined;
      if (had) return { request: had.request, seq: had.seq, duplicate: true, publish: [] };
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
      if (asker !== work.owner && !this.q("SELECT 1 FROM members WHERE request = ? AND agent = ?").get(request, asker)) throw new Error("not part of this request");
      this.write("INSERT OR IGNORE INTO members (request, agent) VALUES (?, ?)", request, asked);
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
      const row = this.q("SELECT request, asker, asked, state, result FROM delegations WHERE id = ?").get(delegation) as { request: string; asker: string; asked: string; state: string; result: number | null } | undefined;
      if (!row || row.asked !== from) throw new Error("no such delegation for this agent");
      if (row.state === "returned") return { seq: row.result!, how: "duplicate" as const, publish: [] };
      const work = this.request(row.request)!, open = work.status === "working" || work.status === "waiting";
      const seq = this.keep(row.asker, id, row.request, open ? "result" : "notice", text, open ? "pending" : "noticed");
      this.write("UPDATE delegations SET state = ?, result = ? WHERE id = ?", open ? "returned" : "late", seq, delegation);
      if (!open) return { seq, how: "notice" as const, publish: [] };
      const left = (this.q("SELECT count(*) AS n FROM delegations WHERE request = ? AND state = 'open'").get(row.request) as { n: number }).n;
      this.touch(row.request, left === 0 ? "working" : undefined);
      return { seq, how: "work" as const, publish: [{ kind: "wake", agent: row.asker, seq }] };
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
  finish(request: string): Published[] { return this.tx(() => { this.touch(request, "answered"); return [{ kind: "request", id: request, status: "answered" }]; }); }
  /** Stop: the request, its open delegations and what is still queued for it, together. */
  stop(request: string): Published[] {
    return this.tx(() => {
      this.touch(request, "cancelled");
      this.write("UPDATE delegations SET state = 'request-cancelled' WHERE request = ? AND state = 'open'", request);
      this.write("UPDATE inbox SET state = 'dropped', why = 'request stopped' WHERE request = ? AND state = 'pending'", request);
      this.write("DELETE FROM members WHERE request = ?", request);
      return [{ kind: "request", id: request, status: "cancelled" }];
    });
  }
  // Reads, each by an index.
  live(owner: string, conversation = "main") { return this.q("SELECT id, status, version FROM requests WHERE owner = ? AND conversation = ? AND status IN ('working', 'waiting')").all(owner, conversation) as { id: string; status: string; version: number }[]; }
  pending(agent: string) { return this.q("SELECT seq, message, request, kind FROM inbox WHERE agent = ? AND state = 'pending' ORDER BY seq").all(agent) as { seq: number; message: string; request: string | null; kind: string }[]; }
  allLive() { return this.q("SELECT id, owner, status FROM requests WHERE status IN ('working', 'waiting')").all() as { id: string; owner: string; status: string }[]; }
  /** Closed requests older than `before`, with their rows, out of the live tables: a bounded batch per transaction. */
  archive(before: number, batch: number): number {
    return this.tx(() => {
      const ids = (this.q("SELECT id FROM requests WHERE at < ? AND status IN ('answered', 'cancelled') ORDER BY at LIMIT ?").all(before, batch) as { id: string }[]).map(row => row.id);
      for (const id of ids) {
        this.q("DELETE FROM inbox WHERE request = ? AND state != 'pending'").run(id);
        this.q("DELETE FROM delegations WHERE request = ?").run(id);
        this.q("DELETE FROM members WHERE request = ?").run(id);
        this.q("DELETE FROM requests WHERE id = ?").run(id);
      }
      return ids.length;
    });
  }
  /** History that is over: n answered requests, each with one returned delegation and two taken messages. */
  seed(n: number): void {
    const now = Date.now() - 86_400_000, body = "x".repeat(200);
    for (let at = 0; at < n; at += 50_000) this.tx(() => {
      for (let i = at; i < Math.min(n, at + 50_000); i += 1) {
        const id = `h${i}`;
        this.q("INSERT INTO requests (id, owner, conversation, principal, status, at) VALUES (?, ?, 'main', 'p', 'answered', ?)").run(id, `a${i % 100}`, now);
        this.q("INSERT INTO members (request, agent) VALUES (?, 'bo')").run(id);
        this.q("INSERT INTO delegations (id, request, asker, asked, state, result) VALUES (?, ?, ?, 'bo', 'returned', 0)").run(`d${i}`, id, `a${i % 100}`);
        this.q("INSERT INTO inbox (agent, message, request, kind, state, body, at) VALUES ('bo', ?, ?, 'ask', 'started', ?, ?)").run(`d${i}`, id, body, now);
        this.q("INSERT INTO inbox (agent, message, request, kind, state, body, at) VALUES (?, ?, ?, 'result', 'started', ?, ?)").run(`a${i % 100}`, `r${i}`, id, body, now);
      }
    });
  }
}
