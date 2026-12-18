import { test } from "node:test";
import assert from "node:assert/strict";
import { replyForMessage } from "./reply.ts";

test("a channel reply includes only its own private Skill preview", () => {
  const entries = [
    { role: "user", causedBy: ["author"], turnId: "share" },
    { role: "user", causedBy: ["other"], turnId: "neighbor" },
    { role: "assistant", text: "Please review the files.", turnId: "share" },
  ];
  const channel = { publicUrl: "https://example.test" };
  const saidIn = (turn: string) => [{ kind: "skill-preview", text: turn === "share" ? "[Review](/?skillDraft=notes&digest=own)" : "[Review](/?digest=other)" }];
  assert.equal(replyForMessage(entries, "author", saidIn, channel), "[Review](https://example.test/?skillDraft=notes&digest=own)\n\nPlease review the files.");
  assert.equal(replyForMessage(entries, "author", saidIn), "Please review the files.");
  assert.equal(replyForMessage(entries, "missing", saidIn, channel), "");
  assert.match(replyForMessage(entries, "author", saidIn, { publicUrl: undefined }), /open the preview in the web conversation/);
});

test("queued requests only receive prose from their own causal turn", () => {
  const entries = [
    { role: "user", causedBy: ["old"], turnId: "t1" },
    { role: "assistant", text: "old answer", turnId: "t1" },
    { role: "user", causedBy: ["new"], turnId: "t2" },
    { role: "assistant", kind: "blocks", text: "research notes", turnId: "t2" },
    { role: "assistant", text: "new answer", turnId: "t2" },
    { role: "assistant", text: "unattributed legacy prose" },
    { role: "user", causedBy: ["later"], turnId: "t3" },
    { role: "assistant", text: "later answer", turnId: "t3" },
  ];
  assert.equal(replyForMessage(entries, "old"), "old answer");
  assert.equal(replyForMessage(entries, "new"), "new answer");
  assert.equal(replyForMessage(entries, "missing"), "", "missing ownership cannot borrow another request's reply");
});
