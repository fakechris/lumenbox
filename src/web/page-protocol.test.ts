import { test } from "node:test";
import assert from "node:assert/strict";
import { missingIds, PAGE_EVENT_IDS, type PageEvent } from "./page-protocol.ts";

const TURN = { agentId: "a1", conversation: "main", turnId: "t1" };

test("an event that names what it is about misses nothing; one that leaves an id out is said to, by name (INV-2853)", () => {
  const whole: PageEvent[] = [
    { type: "text", agentName: "Ada", delta: "Hi", ...TURN },
    { type: "tool_start", agentName: "Ada", tool: "bash", input: {}, phrase: { en: "running a command", zh: "运行命令" }, ...TURN },
    { type: "turn_started", ...TURN, inboundCount: 1 },
    { type: "turn_finished", ...TURN },
    { type: "step_interrupted", ...TURN, reason: "send_now" },
    { type: "prompt", agentId: "a1", conversation: "main", messageId: "m1", text: "hello" },
    { type: "question", agentId: "a1", agentName: "Ada", conversation: "main", questionId: "q1", question: "Which?" },
    { type: "wait_settled", kind: "secret", id: "w1", agentId: "a1", how: "answered" },
    { type: "task_changed", taskId: "t12", revision: "r" },
    { type: "box_setup", line: "Starting…" },
  ];
  for (const event of whole) assert.deepEqual(missingIds(event), [], event.type);
  assert.deepEqual(missingIds({ type: "text", agentId: "a1", delta: "Hi" }), ["conversation", "turnId"]);
  assert.deepEqual(missingIds({ type: "question", agentId: "a1", conversation: "main", question: "Which?" }), ["questionId"]);
  assert.deepEqual(missingIds({ type: "prompt", agentId: "a1", conversation: "", messageId: "m1" }), ["conversation"], "an empty id names nothing");
  assert.deepEqual(missingIds({ type: "no_such_event" }), ["type"]);
});

test("what a turn did not say, and a failure of no turn, say so themselves rather than by leaving the turn out", () => {
  const said = { type: "told", agentId: "a1", agentName: "Ada", text: "Paused." } as const;
  assert.deepEqual(missingIds({ ...said, conversation: "main", turnId: "t1" } satisfies PageEvent), []);
  assert.deepEqual(missingIds({ ...said, conversation: "main", scope: "conversation" } satisfies PageEvent), []);
  assert.deepEqual(missingIds({ ...said, conversation: "main" }), ["turnId|scope"], "neither a turn nor the word that there is none");
  const failed = { type: "turn_failed", agentId: "a1", error: "no key", waiting: 0 } as const;
  assert.deepEqual(missingIds({ ...failed, ...TURN } satisfies PageEvent), []);
  assert.deepEqual(missingIds({ ...failed, conversation: "main", scope: "conversation", messageIds: ["m1"] } satisfies PageEvent), []);
  assert.deepEqual(missingIds({ ...failed, scope: "agent" } satisfies PageEvent), []);
  assert.deepEqual(missingIds(failed), ["turnId|scope"]);
  assert.deepEqual(missingIds({ type: "error", message: "A routine stopped." }), ["agentId|boxId|taskId"], "a notice is about something");
  assert.deepEqual(missingIds({ type: "error", message: "A routine stopped.", boxId: "b1" } satisfies PageEvent), []);
});

test("the list of ids is plain data a page can be handed: every type, with names only", () => {
  const sent = JSON.parse(JSON.stringify(PAGE_EVENT_IDS)) as Record<string, { ids: string[]; oneOf?: string[] }>;
  assert.deepEqual(sent, PAGE_EVENT_IDS);
  assert.ok(Object.keys(sent).length >= 40);
  for (const [type, rule] of Object.entries(sent)) assert.ok(Array.isArray(rule.ids) && rule.ids.every(id => typeof id === "string" && id !== "type"), type);
  for (const type of ["text", "tool_end", "turn_ended", "turn_interrupted", "usage"]) assert.deepEqual(sent[type]!.ids, ["agentId", "conversation", "turnId"], type);
});

// These lines are the check: each must fail to compile, or the directive above it is itself an error.
test("an event that leaves out the id of what it is about does not compile", () => {
  const send = (_event: PageEvent): void => {};
  // @ts-expect-error a turn's words name their conversation and turn
  send({ type: "text", agentId: "a1", agentName: "Ada", delta: "Hi" });
  // @ts-expect-error what is told names its turn or says it has none
  send({ type: "told", agentId: "a1", agentName: "Ada", text: "Paused.", conversation: "main" });
  // @ts-expect-error a failure with no turn says whose it is
  send({ type: "turn_failed", agentId: "a1", error: "no key", waiting: 0 });
  // @ts-expect-error a turn's end names the turn
  send({ type: "turn_finished", agentId: "a1" });
  // @ts-expect-error a question names its wait
  send({ type: "question", agentId: "a1", agentName: "Ada", conversation: "main", question: "Which?" });
  // @ts-expect-error a person's message names its conversation
  send({ type: "prompt", agentId: "a1", messageId: "m1", text: "hello" });
  // @ts-expect-error a notice is about an agent, a computer or a task
  send({ type: "error", message: "A routine stopped." });
});
