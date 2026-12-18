import assert from "node:assert/strict";
import { test } from "node:test";
import { toDisplayEntries } from "./transcript.ts";

test("a host-recorded skill preview appears in the thread without being mistaken for a Tell", () => {
  const at = "2026-12-01T00:00:02Z", text = "[Review skill draft](/?skillDraft=notes)";
  const raw = [
    { role: "user", text: "Share notes", fromPerson: true, turnId: "turn", at },
    { role: "assistant", kind: "blocks", turnId: "turn", at, blocks: [
      { type: "tool_use", id: "pack", name: "UseMcpTool", input: {} },
      { type: "tool_use", id: "tell", name: "Tell", input: { text: "Ready" } },
      { type: "tool_use", id: "routine", name: "write_file", input: {} },
    ] },
    { role: "user", kind: "results", turnId: "turn", at, blocks: [
      { type: "tool_result", tool_use_id: "pack", content: "preview" },
      { type: "tool_result", tool_use_id: "tell", content: "delivered" },
      { type: "tool_result", tool_use_id: "routine", content: "written" },
    ] },
  ];
  const drawn = toDisplayEntries(raw, [], undefined, undefined, undefined, () => [
    { kind: "skill-preview", callId: "pack", conversation: "main", turnId: "turn", text, at },
    { kind: "told", callId: "tell", conversation: "main", turnId: "turn", text: "Ready", at },
    { kind: "routine-receipt", callId: "routine", conversation: "main", turnId: "turn", text: "Registered paused", at },
  ]);
  assert.deepEqual(drawn.filter(e => e.kind === "text").map(e => e.text), ["Share notes", text, "Ready", "Registered paused"]);
});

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
  const legacyTellAt = "2026-12-01T00:00:02Z";
  const legacyBatch = [
    { role: "user", text: "A", fromPerson: true, turnId: "turn", at: "2026-12-01T00:00:00Z" },
    { role: "assistant", kind: "blocks", turnId: "turn", at: "2026-12-01T00:00:01Z", blocks: [{ type: "tool_use", id: "tell", name: "Tell", input: { text: "B" } }] },
    { role: "user", text: "P", fromPerson: true, turnId: "turn", at: "2026-12-01T00:00:03Z" },
    { role: "user", kind: "results", turnId: "turn", at: "2026-12-01T00:00:04Z", blocks: [{ type: "tool_result", tool_use_id: "tell", content: "delivered" }] },
  ];
  const legacyProjection = toDisplayEntries(legacyBatch, [], undefined, undefined, undefined, () => [
    { turnId: "turn", conversation: "main", kind: "told", text: "B", at: legacyTellAt },
  ]);
  const legacyTell = legacyProjection.find(entry => entry.kind === "text" && entry.text === "B");
  assert.deepEqual({
    messages: legacyProjection.filter(entry => entry.kind === "text").map(entry => entry.kind === "text" && entry.text),
    at: legacyTell?.kind === "text" ? legacyTell.at : undefined,
    messageAt: legacyTell?.kind === "text" ? legacyTell.messageAt : undefined,
  }, { messages: ["A", "B", "P"], at: legacyTellAt, messageAt: legacyTellAt }, "a legacy Tell stays at delivery time when later tool results arrive after a newer topic");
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

  for (const withResults of [false, true]) {
    const sameTime = "2026-12-01T00:00:05Z";
    const entries = [
      { role: "user", text: "A", fromPerson: true, turnId: "turn", at: "2026-12-01T00:00:00Z" },
      { role: "assistant", kind: "blocks", turnId: "turn", at: sameTime, blocks: [{ type: "tool_use", id: "success", name: "Tell", input: { text: "B" } }] },
      ...(withResults ? [{ role: "user", kind: "results", turnId: "turn", at: sameTime, blocks: [{ type: "tool_result", tool_use_id: "success", content: "delivered" }] }] : []),
      { role: "user", text: "P", fromPerson: true, turnId: "turn", at: sameTime },
    ];
    const result = toDisplayEntries(entries, [], undefined, undefined, undefined, () => [{ ...said()[0]!, callId: "success", at: sameTime }]);
    assert.deepEqual(result.filter(e => e.kind === "text").map(e => e.kind === "text" && e.text), ["A", "B", "P"], withResults ? "results keep the Tell ahead of a later message at the same time" : "the call anchor keeps a Tell ahead before results arrive");
  }

  const laterDelivery = [
    { role: "user", text: "A", fromPerson: true, turnId: "turn", at: "2026-12-01T00:00:00Z" },
    { role: "assistant", kind: "blocks", turnId: "turn", at: "2026-12-01T00:00:01Z", blocks: [{ type: "tool_use", id: "success", name: "Tell", input: { text: "B" } }] },
    { role: "user", text: "P", fromPerson: true, turnId: "turn", at: "2026-12-01T00:00:02Z" },
  ];
  const delayed = toDisplayEntries(laterDelivery, [], undefined, undefined, undefined, () => [{ ...said()[0]!, callId: "success", at: "2026-12-01T00:00:03Z" }]);
  assert.deepEqual(delayed.filter(e => e.kind === "text").map(e => e.kind === "text" && e.text), ["A", "P", "B"], "a delivery later than the person's message remains after it");

  const backgroundRaw = [
    { role: "user", text: "[from the host (host:audit)] Audit task t1: inspect.", host: true, turnId: "background", at: "2026-12-01T00:00:00Z" },
    { role: "assistant", kind: "blocks", turnId: "background", at: "2026-12-01T00:00:01Z", blocks: [{ type: "tool_use", id: "tell", name: "Tell", input: { text: "B" } }] },
  ];
  const background = toDisplayEntries(backgroundRaw, [], undefined, undefined, undefined, () => [{ ...said()[0]!, turnId: "background", callId: "tell" }]);
  assert.equal(background.some(e => e.kind === "tools" && e.background), true, "the source turn is classified as background");
  assert.equal(background.find(e => e.kind === "text" && e.told)?.background, true, "the Tell keeps its tool-only turn's background classification");
});
