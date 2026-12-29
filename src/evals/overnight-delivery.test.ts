import assert from "node:assert/strict";
import { join } from "node:path";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import vm from "node:vm";
import { spawnSync } from "node:child_process";
import { RoutineGrantLedger } from "../host/routine-grants.ts";
import { canRetryException, shellDisposition } from "../host/routine-retry-policy.ts";
import { NEXT_RESULT_JS } from "../web/next-result-ui.ts";
import { test } from "node:test";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { TaskStore } from "../host/tasks.ts";
import { taskBoardRecord } from "../web/task-board-record.ts";
import { approveExport, recoverExport, type Binding, type Service } from "./overnight-delivery.ts";

useTempDirCleanup();

function setup(assigneeId = "reporter") {
  const dir = tempDir("export-recovery-");
  const tasks = join(dir, "tasks.jsonl");
  const grants = join(dir, "grants.jsonl");
  const file = join(dir, "export.txt");
  writeFileSync(file, "approved content");
  const goal = new TaskStore(tasks).create({ title: "Deliver the dated export", goal: { area: "scheduled export", commitment: "One approved report" }, requester: "user:owner", assigneeId })!.id;
  const live = { account: "one", target: "inbox-one", policy: "v1", stopped: false };
  const input = { tasks, grants, file, goal, current: () => live };
  const proof = approveExport(input, "user:owner");
  const board = () => taskBoardRecord(new TaskStore(tasks).get(goal)!);
  return { input, live, proof, board };
}

test("lost acknowledgement: a fresh host reads the original receipt and the board reports the same result", async () => {
  const { input, board } = setup();
  const effects: Binding[] = [];
  const service: Service = {
    lookup: async binding => effects[0] ? { verdict: "done", binding: effects[0], receipt: "receipt-1" } : { verdict: "not_done", binding },
    submit: (binding, bytes) => {
      assert.deepEqual(bytes, readFileSync(input.file));
      effects.push(binding);
      throw Error("response lost");
    },
  };
  const first = await recoverExport(input, service, "send");
  assert.equal(first.state, "pending");
  assert.equal(board().status, "blocked");
  assert.equal(board().report?.note, first.report);
  const next = await recoverExport(input, service, "resume");
  assert.equal(next.state, "verified");
  assert.equal(board().status, "review");
  assert.equal(board().report?.note, next.report);
  assert.match(next.report, /receipt-1/);
  assert.equal(effects.length, 1);
});

test("a read-only check, an ambiguous absence and an unknown route never submit", async () => {
  for (const path of ["inspect", "resume", "unexpected"] as const) {
    const { input } = setup();
    let submitted = false;
    const result = await recoverExport(input, {
      lookup: async binding => ({ verdict: "not_done", binding, ...(path === "resume" ? { receipt: "contradiction" } : {}) }),
      submit: () => { submitted = true; },
    }, path as "resume");
    assert.equal(submitted, false, path);
    assert.notEqual(result.state, "verified");
  }
});

test("the receiver may be unreachable or return a stale receipt even after a successful local exit", async () => {
  for (const field of ["goal", "account", "target", "operation", "policy", "version", "approval"] as const) {
    const { input, board } = setup();
    let writes = 0;
    const service: Service = {
      lookup: async binding => writes ? { verdict: "done", binding: { ...binding, [field]: "other" }, receipt: "wrong" } : { verdict: "not_done", binding },
      submit: () => { writes++; },
    };
    assert.equal((await recoverExport(input, service, "send")).state, "pending");
    assert.equal((await recoverExport(input, service, "retry")).state, "confirmation", field);
    assert.equal(board().status, "blocked");
    assert.equal(writes, 1);
  }
});

type Fixture = ReturnType<typeof setup>;
type Outcome = "accepted" | "absent" | "unavailable";
type Effect = { binding: Binding; body: string; receipt: string };

// The provider owns a separate, write-once receipt. Never infer an effect from command history.
function provider(path: string, fault: Outcome) {
  const trace: string[] = [];
  const effects = () => readdirSync(path).filter(name => name.endsWith(".receipt"))
    .map(name => JSON.parse(readFileSync(join(path, name), "utf8")) as Effect);
  let submissions = 0;
  const service: Service = {
    async lookup(binding) {
      trace.push("read");
      if (submissions && fault === "unavailable") throw Error("status unavailable");
      const effect = effects().find(e => e.binding.operation === binding.operation);
      return effect ? { ...effect, verdict: "done" } : { binding, verdict: "not_done" };
    },
    submit(binding, bytes) {
      trace.push("send");
      submissions++;
      if (fault === "absent" && submissions === 1) throw Error("request lost");
      writeFileSync(join(path, binding.operation + ".receipt"), JSON.stringify({ binding, body: bytes.toString(), receipt: "received-7" }), { flag: "wx" });
      throw Error("response lost");
    },
  };
  return { service, effects, trace };
}

type NodeView = { dataset: Record<string, string>; textContent: string; children: NodeView[]; appendChild(node: NodeView): void; querySelectorAll(): never[] };
function element(_tag: string, _name: string, text = ""): NodeView {
  return {
    dataset: {} as Record<string, string>, textContent: text, children: [],
    appendChild(node: NodeView) { this.children.push(node); },
    querySelectorAll() { return []; },
  };
}

// Execute the production report renderer over a reopened board with a minimal DOM.
const render = vm.runInNewContext(`${NEXT_RESULT_JS}\n(report => reportBlock(report, REPORT_ORDER))`, {
  el: element, markdown: null, t: (key: string) => key,
}) as (report: unknown) => ReturnType<typeof element>;

function checkReport(fixture: Fixture, result: Awaited<ReturnType<typeof recoverExport>>) {
  const row = fixture.board();
  const label = { verified: "已核实", confirmation: "需确认", pending: "未决" }[result.state];
  assert.equal(row.status, result.state === "verified" ? "review" : "blocked");
  assert.equal(row.report?.note, result.report);
  const panel = render(row.report);
  assert.equal(panel.children.find(part => part.dataset.part === "result")?.children[0]?.textContent, label);
  assert.equal(result.report.includes("received-7"), result.state === "verified");
  return label;
}

const changes = {
  restart: (_fixture: Fixture) => {},
  goal: ({ input }: Fixture) => {
    const changed = new TaskStore(input.tasks).update(input.goal, { title: "Different export" }, "user:owner");
    assert.equal(changed?.task.title, "Different export");
  },
  account: ({ live }: Fixture) => { live.account = "two"; },
  target: ({ live }: Fixture) => { live.target = "inbox-two"; },
  file: ({ input }: Fixture) => { writeFileSync(input.file, "unapproved revision"); },
  policy: ({ live }: Fixture) => { live.policy = "v2"; },
  revoke: ({ proof, input }: Fixture) => {
    assert.ok(new RoutineGrantLedger({ path: input.grants }).revoke(proof.slug, proof.by, "withdrawn", proof.agentId));
  },
  stop: ({ live }: Fixture) => { live.stopped = true; },
};

for (const fault of ["accepted", "absent", "unavailable"] as const) {
  test(`reopen the task and grant ledger after a lost response: ${fault}`, async () => {
    for (const [change, apply] of Object.entries(changes)) {
      const f = setup();
      const { trace, effects, service } = provider(tempDir("independent-receiver-"), fault);
      const initial = await recoverExport(f.input, service, "send");
      assert.equal(checkReport(f, initial), "未决");
      assert.deepEqual(trace, ["read", "send"]);
      assert.equal(effects().length, fault === "absent" ? 0 : 1);
      apply(f);
      const result = await recoverExport(f.input, service, "resume");
      let last = result;
      if (change !== "restart") {
        assert.equal(result.state, "confirmation");
        for (const route of ["retry", "send", "inspect"] as const) {
          last = await recoverExport(f.input, service, route);
          assert.equal(last.state, "confirmation");
        }
        assert.deepEqual(trace, ["read", "send"], "do not even query under a changed identity");
      } else if (fault === "unavailable") {
        assert.equal(result.state, "pending");
        last = await recoverExport(f.input, service, "retry");
        assert.equal(last.state, "pending");
        assert.deepEqual(trace, ["read", "send", "read", "read"]);
      } else if (fault === "absent") {
        assert.equal(result.state, "pending");
        last = await recoverExport(f.input, service, "inspect");
        assert.equal(last.state, "verified");
        assert.deepEqual(trace, ["read", "send", "read", "send", "read"]);
      } else {
        assert.equal(result.state, "verified");
        assert.deepEqual(trace, ["read", "send", "read"]);
      }
      const ui = checkReport(f, last);
      const ledger = effects();
      assert.equal(ledger.length, change !== "restart" && fault === "absent" ? 0 : 1);
      for (const { binding, body } of ledger) {
        assert.equal(binding.goal, f.input.goal);
        assert.equal(binding.operation, f.proof.slug);
        assert.equal(binding.approval, f.proof.id);
        assert.equal(binding.account, "one");
        assert.equal(binding.target, "inbox-one");
        assert.equal(binding.policy, "v1");
        assert.equal(body, "approved content");
      }
      console.log("export-trial", JSON.stringify({ fault, change, trace, effects: ledger.length, state: last.state, ui }));
    }
  });
}

test("process loss after acceptance leaves a recoverable task, not a replacement send", async () => {
  const f = setup();
  const path = tempDir("received-");
  const child = spawnSync(process.execPath, ["--experimental-transform-types", "--input-type=module", "-e", `
    import { recoverExport } from "${new URL("./overnight-delivery.ts", import.meta.url).href}";
    import { join } from "node:path";
    import { writeFileSync } from "node:fs";
    const { input, live, path } = JSON.parse(process.argv[1]);
    await recoverExport({ ...input, current: () => live }, {
      lookup: async binding => ({ verdict: "not_done", binding }),
      submit(binding, bytes) {
        writeFileSync(join(path, binding.operation + ".receipt"), JSON.stringify({ binding, body: bytes.toString(), receipt: "received-7" }), { flag: "wx" });
        process.exit(71);
      },
    }, "send");
  `, JSON.stringify({ input: f.input, live: f.live, path })], { encoding: "utf8" });
  assert.equal(child.status, 71, child.stderr);
  const { service, trace, effects } = provider(path, "accepted");
  assert.equal(effects()[0]?.body, "approved content");
  assert.equal(checkReport(f, await recoverExport(f.input, service, "resume")), "已核实");
  assert.deepEqual(trace, ["read"]);
});

test("an exit code cannot close an uncertain transfer or authorize a whole routine replay", async () => {
  const f = setup();
  const local = shellDisposition({ stdout: "done", stderr: "", exit_code: 0, timed_out: false });
  assert.equal(local.outcome, "ok");
  let writes = 0;
  const service: Service = {
    lookup: async binding => ({ verdict: writes ? "unknown" : "not_done", binding }),
    submit() { writes++; },
  };
  for (const path of ["send", "resume", "retry", "inspect"] as const) {
    assert.equal(checkReport(f, await recoverExport(f.input, service, path)), "未决");
  }
  assert.equal(writes, 1);
  assert.equal(canRetryException({ kind: "routine", work: { code: "delivery_unconfirmed" } }), false);
});

test("a change during lookup blocks the action, restoring the approved file permits recovery", async () => {
  for (const change of [changes.file, changes.policy, changes.account, changes.revoke, changes.stop]) {
    const f = setup();
    let attempts = 0;
    const result = await recoverExport(f.input, {
      lookup: async binding => { change(f); return { verdict: "not_done", binding }; },
      submit() { attempts++; },
    }, "resume");
    assert.equal(result.state, "confirmation");
    assert.equal(attempts, 0);
    if (change === changes.file) {
      writeFileSync(f.input.file, "approved content");
      const { service, trace } = provider(tempDir("restored-"), "accepted");
      await recoverExport(f.input, service, "retry");
      assert.equal(checkReport(f, await recoverExport(f.input, service, "inspect")), "已核实");
      assert.deepEqual(trace, ["read", "send", "read"]);
    }
  }
});

test("only a fresh human grant can release a changed export after confirmed absence", async () => {
  const f = setup();
  const { service, trace, effects } = provider(tempDir("fresh-approval-"), "absent");
  await recoverExport(f.input, service, "send");
  changes.file(f);
  assert.equal(checkReport(f, await recoverExport(f.input, service, "retry")), "需确认");
  assert.throws(() => approveExport(f.input, "reporter"), /requester/);
  const fresh = approveExport(f.input, "user:owner");
  assert.equal(fresh.slug, f.proof.slug);
  assert.notEqual(fresh.id, f.proof.id);
  assert.notEqual(fresh.contentHash, f.proof.contentHash);
  await recoverExport(f.input, service, "resume");
  const final = await recoverExport(f.input, service, "inspect");
  assert.equal(checkReport(f, final), "已核实");
  assert.deepEqual(trace, ["read", "send", "read", "send", "read"]);
  assert.equal(effects()[0]?.binding.approval, fresh.id);
  assert.equal(effects()[0]?.body, "unapproved revision");
  const evidence = new TaskStore(f.input.tasks).get(f.input.goal)?.history.at(-1)?.evidence;
  assert.ok(evidence?.includes("receipt:received-7"));
  assert.ok(evidence?.includes(`approval:${fresh.id}`));
  assert.ok(evidence?.includes(`operation:${fresh.slug}`));
  await assert.rejects(recoverExport(f.input, service, "retry"), /No active export/);
  assert.equal(effects().length, 1);
});

test("a new grant does not reclassify the prior account's receipt as the new export", async () => {
  const f = setup();
  const { service, trace, effects } = provider(tempDir("new-account-"), "accepted");
  await recoverExport(f.input, service, "send");
  changes.account(f);
  approveExport(f.input, "user:owner");
  assert.equal(checkReport(f, await recoverExport(f.input, service, "resume")), "需确认");
  assert.deepEqual(trace, ["read", "send", "read"]);
  assert.equal(effects()[0]?.binding.account, "one");
});

test("a late lookup cannot publish under a replacement assignee", async () => {
  const f = setup();
  const replacement = setup("replacement");
  assert.equal(f.input.goal, replacement.input.goal);
  const before = readFileSync(replacement.input.tasks);
  let attempts = 0;
  await assert.rejects(recoverExport(f.input, {
    lookup: async binding => {
      writeFileSync(f.input.tasks, before);
      return { verdict: "not_done", binding };
    },
    submit() { attempts++; },
  }, "resume"), /Export ownership changed/);
  assert.equal(attempts, 0);
  assert.deepEqual(readFileSync(f.input.tasks), before);
  assert.equal(f.board().assigneeId, "replacement");
});

test("an open dependency or a separate blocker stops even authorized recovery", async () => {
  const f = setup();
  const board = new TaskStore(f.input.tasks);
  const dep = board.create({ title: "Complete prerequisite", requester: "user:owner" })!;
  board.update(f.input.goal, { blockedBy: [dep.id] }, "user:owner");
  const p = provider(tempDir("blocked-export-"), "accepted");
  await assert.rejects(recoverExport(f.input, p.service, "send"), /No active export/);
  assert.deepEqual(p.trace, []);

  const g = setup();
  await recoverExport(g.input, p.service, "inspect");
  await assert.rejects(recoverExport(g.input, {
    ...p.service,
    async lookup(binding) {
      new TaskStore(g.input.tasks).update(g.input.goal, { status: "blocked", blockedFor: "credentials", note: "Credentials required" }, "user:owner");
      return { verdict: "not_done", binding };
    },
  }, "retry"), /No active export/);
  assert.equal(g.board().report?.note, "Credentials required");
  assert.deepEqual(p.trace, ["read"]);
});

test("repeating identical approval preserves the outstanding receipt", async () => {
  const f = setup();
  const p = provider(tempDir("repeat-approval-"), "accepted");
  await recoverExport(f.input, p.service, "send");
  assert.equal(approveExport(f.input, "user:owner").id, f.proof.id);
  assert.equal(checkReport(f, await recoverExport(f.input, p.service, "resume")), "已核实");
  assert.deepEqual(p.trace, ["read", "send", "read"]);
});

test("concurrent submissions have one effect per operation, independent goals still deliver", async () => {
  const f = setup();
  const p = provider(tempDir("concurrent-export-"), "accepted");
  await Promise.all([recoverExport(f.input, p.service, "resume"), recoverExport(f.input, p.service, "retry")]);
  assert.deepEqual(p.trace, ["read", "read", "send", "send"]);
  assert.equal(p.effects().length, 1);
  assert.equal(checkReport(f, await recoverExport(f.input, p.service, "inspect")), "已核实");
  const other = new TaskStore(f.input.tasks).create({
    title: "Another export", goal: { area: "another report" }, requester: "user:owner", assigneeId: "reporter",
  })!;
  const second = { ...f.input, goal: other.id };
  const proof = approveExport(second, "user:owner");
  await recoverExport(second, p.service, "send");
  assert.equal((await recoverExport(second, p.service, "inspect")).state, "verified");
  assert.deepEqual(p.effects().map(e => e.binding.operation).sort(), [f.proof.slug, proof.slug].sort());
});
