import assert from "node:assert/strict";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { ConversationUsage } from "../host/conversation-usage.ts";
import { UsageLog } from "../host/usage.ts";
import { tempDir } from "../testing/temp-dir.ts";
import { conversationRead } from "./conversation-reads.ts";

test("a usage ledger that cannot be read is said, and an empty one is not mistaken for it", () => {
  const home = tempDir("agentbox-usage-read-"), broken = join(home, "broken.jsonl");
  const read = (path: string) => conversationRead(new URL("http://localhost/api/conversation-usage"), new UsageLog(path), "a", "main", undefined) as ConversationUsage;
  try {
    mkdirSync(broken); // a directory where the file belongs: it exists and cannot be read
    assert.deepEqual([read(broken).calls, read(broken).incomplete], [0, true]);
    assert.deepEqual([read(join(home, "none.jsonl")).calls, read(join(home, "none.jsonl")).incomplete], [0, undefined]);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
