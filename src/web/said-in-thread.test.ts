import assert from "node:assert/strict";
import { test } from "node:test";
import { toDisplayEntries } from "./transcript.ts";

test("a delivered Tell survives snapshots before its slow tool batch has results and keeps its original place afterward", () => {
  const raw = [
    { role: "user", text: "A", fromPerson: true, turnId: "turn", at: "2026-12-01T00:00:00Z" },
    { role: "assistant", kind: "blocks", turnId: "turn", at: "2026-12-01T00:00:01Z", blocks: [
      { type: "tool_use", id: "tell", name: "Tell", input: { text: "B" } }, { type: "tool_use", id: "slow", name: "bash", input: {} },
    ] },
  ];
  const said = () => [{ turnId: "turn", conversation: "main", kind: "told" as const, callId: "tell", text: "B", at: "2026-12-01T00:00:02Z" }];
  const words = () => toDisplayEntries(raw, [], undefined, undefined, undefined, said).filter(e => e.kind === "text").map(e => e.kind === "text" && e.text);
  assert.deepEqual(words(), ["A", "B"]);
  raw.push({ role: "user", kind: "results", turnId: "turn", at: "2026-12-01T00:00:04Z", blocks: [
    { type: "tool_result", tool_use_id: "tell", content: "delivered" }, { type: "tool_result", tool_use_id: "slow", content: "ok" },
  ] } as never);
  raw.push({ role: "user", text: "P", fromPerson: true, turnId: "turn", at: "2026-12-01T00:00:05Z" });
  assert.deepEqual(words(), ["A", "B", "P"], "results never duplicate or relocate the delivered message");
  const tied = "2026-12-01T00:00:05Z";
  const mixed = [
    { role: "user", text: "A", fromPerson: true, turnId: "turn", at: "2026-12-01T00:00:00Z" },
    { role: "assistant", kind: "blocks", turnId: "turn", at: "2026-12-01T00:00:01Z", blocks: [{ type: "tool_use", id: "failed", name: "Tell", input: { text: "refused" } }] },
    { role: "user", kind: "results", turnId: "turn", at: "2026-12-01T00:00:02Z", blocks: [{ type: "tool_result", tool_use_id: "failed", content: "refused", is_error: true }] },
    { role: "user", text: "P", fromPerson: true, turnId: "turn", at: tied },
    { role: "assistant", kind: "blocks", turnId: "turn", at: tied, blocks: [{ type: "tool_use", id: "success", name: "Tell", input: { text: "B" } }] },
  ];
  const projection = toDisplayEntries(mixed, [], undefined, undefined, undefined, () => [{ ...said()[0]!, callId: "success", at: tied }]);
  assert.deepEqual(projection.filter(e => e.kind === "text").map(e => e.kind === "text" && e.text), ["A", "P", "B"], "a failed Tell is not an anchor for a later delivered Tell, even within one millisecond");
});
