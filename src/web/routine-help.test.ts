import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { ExceptionLedger, noteRoutineEnd, noteRoutineHelp } from "../host/exceptions.ts";
import { maySeeHelp } from "../host/routine-help.ts";
import { dispatchRoutineOutcome, routineRunEnd, type RoutineRunMarks } from "../host/routine-outcome.ts";
import { hostExtrasForTurn } from "../host/routine-outbound.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import type { RoutineNoticeDeps } from "./routine-notices.ts";
import { watchRoutineHelp } from "./routine-help.ts";

useTempDirCleanup();
const flush = () => new Promise<void>(resolve => setImmediate(resolve));

function harness() {
  const path = join(tempDir("routine-help-"), "exceptions.jsonl");
  const sent: string[] = [];
  const state = { owner: "chris", online: false };
  const deps = {
    reach: {
      ownerOf: () => state.owner ? { id: state.owner } : undefined,
      tell: async (person: string, text: string, why: { exempt: boolean }) => {
        assert.equal(why.exempt, true);
        sent.push(person + " " + text);
        return { delivered: state.online };
      },
    },
    principals: { list: () => [{ id: "guest" }, { id: "ops" }], roleOf: (id: string) => id === "ops" ? "admin" : "driver" },
    localeOfPerson: () => "zh", log: () => {},
  } as unknown as RoutineNoticeDeps;
  return { path, sent, state, deps };
}

test("restricted routine persists help before acknowledging it, retries after restart and closes only on real success", async () => {
  const { path, sent, state, deps } = harness();
  const ledger = new ExceptionLedger(path);
  const stop = watchRoutineHelp(ledger, deps);
  const run: RoutineRunMarks & { id: string } = {
    id: "run1", state: "taken", requestHelp: kind => noteRoutineHelp(ledger, "daily", "ada", kind, "chris"),
  };
  const { routineRunOf } = hostExtrasForTurn({ routineRunOf: () => run }, true, run.id);
  const report = (outcome: string) => dispatchRoutineOutcome({ outcome, needsHuman: "credential", reason: "sensitive-example" }, "routine/daily", routineRunOf);
  assert.equal(report("done").isError, true);
  assert.equal(report("blocked").isError, undefined);
  assert.equal(new ExceptionLedger(path).list().length, 1);
  dispatchRoutineOutcome({ outcome: "done" }, "routine/daily", routineRunOf);
  const end = routineRunEnd({ result: "done", code: undefined, reason: undefined }, run, undefined);
  assert.equal(end.result, "blocked");
  assert.equal(end.code, "help_credential");
  noteRoutineEnd(ledger, "daily", "ada", end.result, end.reason, end.code);
  noteRoutineHelp(ledger, "daily", "ada", "credential", "chris");
  await flush();
  assert.equal(sent.length, 1);
  assert.match(sent[0]!, /^chris .*凭据/);
  assert.doesNotMatch(JSON.stringify([sent, ledger.list(), end]), /sensitive-example/);
  assert.equal(ledger.list()[0]?.notifiedAt, undefined);
  stop();
  state.online = true;
  const recovered = new ExceptionLedger(path);
  const close = watchRoutineHelp(recovered, deps);
  await flush();
  assert.equal(sent.length, 2);
  assert.ok(recovered.list()[0]?.notifiedAt);
  recovered.compact();
  close();
  const reopened = new ExceptionLedger(path);
  const finish = watchRoutineHelp(reopened, deps);
  noteRoutineHelp(reopened, "daily", "ada", "credential", "chris");
  await flush();
  assert.equal(sent.length, 2);
  noteRoutineEnd(reopened, "daily", "ada", "noop", undefined);
  noteRoutineEnd(reopened, "daily", "other", "done", undefined);
  assert.equal(reopened.list()[0]?.resolvedAt, undefined);
  noteRoutineEnd(reopened, "daily", "ada", "done", undefined);
  assert.equal(reopened.list()[0]?.resolution, "succeeded");
  finish();
});

test("a different run or a different owner cannot take over a pending request", async () => {
  const { path, sent, state, deps } = harness();
  const ledger = new ExceptionLedger(path);
  const run = { id: "new", state: "taken" as const };
  assert.equal(hostExtrasForTurn({ routineRunOf: (_conversation: string) => run }, false, "old").routineRunOf?.("routine/daily"), undefined);
  noteRoutineHelp(ledger, "daily", "ada", "risk", "former");
  const help = ledger.list()[0]!.help;
  assert.equal(maySeeHelp(help, "chris", true), false);
  assert.equal(maySeeHelp(help, "former"), true);
  state.online = true;
  const stop = watchRoutineHelp(ledger, deps);
  await flush();
  assert.deepEqual(sent, []);
  state.owner = "";
  noteRoutineHelp(ledger, "shared", "bob", "input");
  await flush();
  assert.equal(sent.length, 1);
  assert.match(sent[0]!, /^ops /);
  assert.equal(maySeeHelp({ kind: "input" }, "guest"), false);
  assert.equal(maySeeHelp({ kind: "input" }, "ops", true), true);
  stop();
});

test("private success does not mask webhook failure, and restart replays only the missing receipt", async () => {
  const { path, sent, state, deps } = harness();
  const requests: RequestInit[] = [];
  const { helpWebhook } = await import("./routine-help-webhook.ts");
  const webhook = helpWebhook("https://example.invalid/hook?token=hidden", () => true, deps.log, async (_url, init) => {
    requests.push(init!);
    return new Response(null, { status: requests.length === 1 ? 503 : 204 });
  });
  state.online = true;
  const ledger = new ExceptionLedger(path);
  const close = watchRoutineHelp(ledger, { ...deps, webhook });
  noteRoutineHelp(ledger, "sensitive-name", "ada", "credential", "chris");
  await flush();
  close();
  const entry = ledger.list()[0]!;
  assert.ok(entry.notifiedAt);
  assert.equal(entry.webhookAt, undefined);
  assert.equal(requests.length, 1);
  assert.equal(requests[0]!.redirect, "error");
  assert.equal(new Headers(requests[0]!.headers).get("Idempotency-Key"), entry.id);
  assert.deepEqual(JSON.parse(String(requests[0]!.body)), {
    event: "routine.needs_human", id: entry.id, kind: "credential", agent: "ada", firstAt: entry.firstAt,
  });
  for (let n = 0; n < 2; n++) {
    const again = new ExceptionLedger(path);
    const stop = watchRoutineHelp(again, { ...deps, webhook });
    await flush();
    stop();
    assert.ok(again.get(entry.id)?.webhookAt);
    assert.equal(again.get(entry.id)?.resolvedAt, undefined);
    again.compact();
  }
  assert.equal(sent.length, 1);
  assert.equal(requests.length, 2);
  assert.equal(requests[0]!.body, requests[1]!.body);
});

test("no webhook for personal installs, unsafe destinations or resolved requests", async () => {
  const { path, deps } = harness();
  const { helpWebhook } = await import("./routine-help-webhook.ts");
  const post = async () => { throw new Error("unexpected call"); };
  assert.equal(helpWebhook("http://example.invalid", () => true, deps.log, post), undefined);
  const hook = helpWebhook("https://example.invalid", () => false, deps.log, post)!;
  assert.equal(await hook({ id: "x", agent: "a", kind: "risk", firstAt: "now" }, new AbortController().signal), false);
  const ledger = new ExceptionLedger(path);
  noteRoutineHelp(ledger, "daily", "ada", "risk", "chris");
  noteRoutineEnd(ledger, "daily", "ada", "done", undefined);
  let calls = 0;
  const close = watchRoutineHelp(ledger, { ...deps, webhook: async () => { calls++; return true; } });
  await flush();
  close();
  assert.equal(calls, 0);
});
