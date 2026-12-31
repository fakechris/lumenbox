import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { Inbox } from "../../agents/inbox.ts";
import type { InboundMessage } from "../../agents/bus.ts";

/** Kill only the test subprocess. Require both the intended cut and the pending admission. */
export function killReportHost(root: string, agent: string, cut: "before-reply" | "confirmation") {
  const child = fileURLToPath(new URL("./report-crash.ts", import.meta.url));
  const result = spawnSync(process.execPath, ["--experimental-transform-types", child, root, agent, cut], {
    env: { ...process.env, AGENTBOX_HOME: root }, encoding: "utf8", timeout: 10_000,
  });
  assert.equal(result.signal, "SIGKILL", result.error?.message ?? result.stderr);
}

export function crashAfterReceipt(root: string, agent: string) {
  killReportHost(root, agent, "confirmation");
  const [row] = new Inbox<InboundMessage>(join(root, "inbox.jsonl")).pending();
  assert.equal(row?.agentId, agent);
  assert.ok(row?.message.forkReceipt);
  return row.message;
}
