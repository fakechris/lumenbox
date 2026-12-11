/** What `GET /api/attention` answers (INV-2853): the reader's items, the urgent first, and the position the answer is at least as new as. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { attentionAnswer } from "./attention-answer.ts";
import type { Attention } from "../host/attention.ts";
import type { Task } from "../host/tasks.ts";

test("the answer carries the position it was asked at, and each item what its work is doing where the reader may read that work", () => {
  const task = { id: "t1", level: 2 } as unknown as Task;
  const answer = { mine: [{ kind: "nudged", ref: "t1", title: "", detail: "" }, { kind: "approval", ref: "a1", title: "", detail: "", urgent: true }], unread: [] } as unknown as Attention;
  const got = attentionAnswer(answer, { position: "e1:41", who: "Chris", task: ref => (ref === "t1" ? task : undefined), mayRead: () => true, reading: () => ({ phase: "doing" }), mayAccept: () => false });
  assert.equal(got.position, "e1:41");
  assert.equal(got.who, "Chris");
  assert.deepEqual(got.mine.map(item => item.ref), ["a1", "t1"], "the urgent first");
  assert.deepEqual(got.mine[1], { kind: "nudged", ref: "t1", title: "", detail: "", reading: { phase: "doing" }, level: 2, requesterSignInRequired: true });
});
