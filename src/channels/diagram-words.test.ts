/** A diagram on its way to a chat: words go out, the ledger keeps the reply as it was written. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { outgoing, spoken } from "./diagram-words.ts";
import type { ChannelAdapter, InboundMessage } from "./manager.ts";
import type { SentLedger, SentRow } from "./sent-ledger.ts";

const REPLY = "Two parts.\n\n```svg\n<svg viewBox=\"0 0 680 90\"><title>Login</title><desc>Page to API.</desc><rect/></svg>\n```\n\nDone.";

test("each road out of a door says the diagram in words, and the ledger holds the reply itself", async () => {
  const sent: unknown[][] = [], noted: Partial<SentRow>[] = [];
  let handler: ((message: InboundMessage) => Promise<string | undefined>) | undefined;
  const adapter = {
    name: "feishu", stop() {},
    start: async (onMessage: typeof handler) => { handler = onMessage; },
    send: async (...args: unknown[]) => { sent.push(args); return "c1"; },
    sendToChat: async (...args: unknown[]) => { sent.push(args); },
  } as unknown as ChannelAdapter;
  const door = outgoing(adapter, { note: (row: SentRow) => { noted.push(row); } } as unknown as SentLedger);
  await door.sendToChat!("feishu:oc_1", REPLY, { replyTo: "m1" });
  assert.equal(await door.send("feishu:ou_1", REPLY), "c1");
  await door.start(async () => REPLY);
  const returned = await handler!({ identity: "feishu:ou_1", chatKey: "feishu:oc_1", text: "?" } as InboundMessage);
  for (const text of [sent[0]![1], sent[1]![1], returned] as string[]) {
    assert.doesNotMatch(text, /<svg|```/);
    assert.match(text, /^Two parts\.\n\n.*Login — Page to API\..*\n\nDone\.$/s);
  }
  assert.deepEqual(sent[0]![2], { replyTo: "m1" }, "what comes after the words is passed on");
  assert.deepEqual(noted.map(row => row.text), [REPLY, REPLY, REPLY]);
  assert.equal(door.name, "feishu");
  assert.equal(door.postTaskCard, undefined, "a method the door lacks stays lacking");
});

test("a message with no diagram goes out as it is, with a ledger or without one", async () => {
  const sent: string[] = [];
  const adapter = { name: "x", sendToChat: async (_to: string, text: string) => { sent.push(text); } } as unknown as ChannelAdapter;
  await outgoing(adapter).sendToChat!("x:1", "```ts\nlet svg = 1;\n```");
  assert.deepEqual(sent, ["```ts\nlet svg = 1;\n```"]);
  assert.match(spoken("```svg\n<svg"), /示意图|Diagram/, "a drawing with no title is still said to be one");
});
