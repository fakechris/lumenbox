/**
 * The daily allowance in the one wake rule (INV-2712, push-gateway/wake-rules.ts), through the server's own wake path: an
 * event raised as urgent wakes a phone inside its quiet hours and when its agent's daily allowance is spent; an ordinary
 * needs-you goes through quiet hours (silently, INV-2705) and is held once the allowance is spent, and the device's
 * diagnostics say so; work a person asked for, ending, is owed to them and counted on no allowance.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import type { AttentionItem } from "../../host/attention.ts";
import type { ClientCredential } from "../mcp-tokens.ts";
import { ChangeLedger } from "./change-ledger.ts";
import type { ClientApiDeps } from "./frame.ts";
import { heldBack } from "../../push-gateway/wake-rules.ts";
import { pushDispatch, wakeDevices } from "./push.ts";
import { PushLog } from "./push-log.ts";

import { tempDir, useTempDirCleanup } from "../../testing/temp-dir.ts";

useTempDirCleanup();

/** Quiet hours that hold now, in UTC: an hour either side. */
const quietNow = () => {
  const clock = (offset: number) => new Date(Date.now() + offset).toISOString().slice(11, 16);
  return { from: clock(-3_600_000), until: clock(3_600_000), timeZone: "UTC" };
};

/** One phone of Dee's, the inbox the page would show her, and the gateway's bodies. */
function world(options: { quiet: boolean; spent: boolean }) {
  const changes = new ChangeLedger(join(tempDir("agentbox-wake-"), "changes.jsonl"));
  const items: AttentionItem[] = [
    { kind: "exception", ref: "x-urgent", title: "Disk alert could not take an urgent event", detail: "Dismiss it once you have seen it.", urgent: true, agentId: "writer" },
    { kind: "exception", ref: "x-plain", title: "Digest is not running", detail: "Resume Writer.", agentId: "writer" },
  ];
  const problems: string[] = [];
  const push = { token: "LumenPushToken[AAAAAAAAAAAAAAAAAAAAAA]", connId: "conn_dee", level: "needs-you" as const, updatedAt: "", ...(options.quiet ? { quiet: quietNow() } : {}) };
  const deps = {
    world: {
      changes, tasks: () => [], agents: () => [],
      reachOf: () => ({ agent: () => true, task: () => true, box: () => true }),
    },
    decisions: { inbox: async () => ({ items, approvals: [], drafts: [], tasks: [], secrets: [] }), noteInbox: async () => {} },
    person: (id: string) => ({ id, name: "Dee", role: "driver" as const }),
    allowanceSpent: () => options.spent, log: (line: string) => { problems.push(line); },
    push: { of: () => push },
  } as unknown as ClientApiDeps;
  const credential = { id: "dev_1", kind: "device", principalId: "dee", label: "phone", scopes: ["work:decide"], createdAt: "", expiresAt: "" } as ClientCredential;
  const sent: { seq: number }[][] = [];
  const fetchImpl = (async (_url: string, init: { body: string }) => { const body = JSON.parse(init.body) as { to: string; seq: number }[]; sent.push(body); return Response.json({ data: body.map(() => ({ status: "ok" })) }); }) as unknown as typeof fetch;
  const log = new PushLog(), dispatch = pushDispatch({ gateway: "http://gateway.test", log, gone: () => {}, warn: () => {}, fetchImpl });
  const stop = wakeDevices({ deps, targets: () => [{ credential, push }], dispatch });
  /** An ordinary item, then an urgent one: wakes are sent in order, so once the urgent one's is sent the ordinary one was decided. */
  const woken = async () => {
    const plain = changes.append({ type: "inbox", id: "exception:x-plain", op: "upsert", assigneeId: "writer" });
    const urgent = changes.append({ type: "inbox", id: "exception:x-urgent", op: "upsert", assigneeId: "writer" });
    for (let tries = 0; tries < 200 && !sent.some(body => body[0]?.seq === urgent.seq); tries += 1) await new Promise(resolve => setTimeout(resolve, 10));
    const held = log.of("dev_1").find(entry => entry.seq === plain.seq)?.outcome;
    assert.deepEqual(problems, []);
    return { urgent: sent.some(body => body[0]?.seq === urgent.seq), ordinary: sent.some(body => body[0]?.seq === plain.seq) ? "sent" : held };
  };
  return { woken, stop: () => { stop(); dispatch.stop(); } };
}

test("an urgent event and an ordinary needs-you (approvals/questions) are never held back by the agent's daily unprompted-message allowance (INV-2795)", async () => {
  for (const options of [{ quiet: true, spent: false }, { quiet: false, spent: true }, { quiet: true, spent: true }, { quiet: false, spent: false }] as const) {
    const phone = world(options);
    assert.deepEqual(await phone.woken(), { urgent: true, ordinary: "sent" }, JSON.stringify(options));
    phone.stop();
  }
  // Work a person asked for, ending, is owed to them; needs-you (approvals & questions) is never held by daily allowance.
  assert.equal(heldBack("completion", { level: "needs-you-and-completions" }, new Date(), true), undefined);
  assert.equal(heldBack("needs-you", { level: "needs-you", quiet: quietNow() }, new Date(), true), undefined, "approvals and questions are never held by daily allowance");
  assert.equal(heldBack("urgent", { level: "needs-you", quiet: quietNow() }, new Date(), true), undefined, "nothing holds an urgent one back");
});
