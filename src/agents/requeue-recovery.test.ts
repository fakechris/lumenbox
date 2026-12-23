/**
 * A message admitted again leaves two rows until its old one is dropped (INV-3511).
 *
 * A requeue writes the new row, then drops the old one. Cut between the two, the next start found both rows, ran the
 * message under the older and left the newer in the inbox — where the start after that found it alone, and ran the same
 * message a second time. The start that finds both now finishes the requeue: the newer row is the message, the older is
 * dropped as requeued under it, and the message runs once however many times the host starts.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { AgentBus } from "./bus.ts";
import { Inbox } from "./inbox.ts";
import type { InboundMessage } from "./admitted-message.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const note = (id: string, text = "probe"): InboundMessage =>
  ({ id, fromId: "system", fromName: "system", text, priority: false, receivedAt: new Date().toISOString(), conversation: "main", execution: { kind: "host", source: "notice" }, admissionKind: "host", toolScope: [] });

/** One start of the host over the same inbox file: what its runner was handed, as [message id, row]. */
async function start(path: string): Promise<{ ran: [string, number | undefined][]; left: number[] }> {
  const inbox = new Inbox<InboundMessage>(path), ran: [string, number | undefined][] = [];
  const registry = { tryGet: (id: string) => ({ id, profile: { name: id } }), has: () => false };
  const bus = new AgentBus(registry as never, (async (_agent: unknown, inbound: readonly InboundMessage[]) => {
    ran.push(...inbound.map(message => [message.id, message.admission] as [string, number | undefined]));
    return { how: "completed", as: "done" };
  }) as never, () => {}, inbox);
  bus.recover();
  await bus.idle();
  return { ran, left: inbox.pending().map(row => row.seq) };
}

test("two rows of one message, found at start: it runs once, under the newer row, and never again", async () => {
  const path = join(tempDir("agentbox-requeue-"), "inbox.jsonl"), inbox = new Inbox<InboundMessage>(path);
  const older = inbox.admit("ada", note("m1")), newer = inbox.admit("ada", note("m1"));
  const first = await start(path), second = await start(path), third = await start(path);
  assert.deepEqual([first.ran, first.left], [[["m1", newer]], []], "the requeue is finished by the start that finds it: nothing of the message is left to find");
  assert.deepEqual([second.ran, third.ran], [[], []], "so no later start runs it again");
  assert.notEqual(older, newer);
});

test("two messages that say the same thing are two messages", async () => {
  const path = join(tempDir("agentbox-requeue-"), "inbox.jsonl"), inbox = new Inbox<InboundMessage>(path);
  inbox.admit("ada", note("m1", "same words")); inbox.admit("ada", note("m2", "same words"));
  const first = await start(path), second = await start(path);
  assert.deepEqual([first.ran.map(row => row[0]).sort(), second.ran], [["m1", "m2"], []]);
});
