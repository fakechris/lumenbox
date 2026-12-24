/**
 * The two summaries `GET /api/transcript` can answer instead of the thread: `context=1`, what filled each model request
 * (INV-3406), and `usage=1`, what the conversation has used (INV-3555). The caller has checked who may read the agent.
 */

import { thresholdSetting } from "../host/compaction-policy.ts";
import { contextView } from "../host/context-view.ts";
import { conversationUsage } from "../host/conversation-usage.ts";
import type { Rates } from "../host/spend.ts";
import type { UsageLog } from "../host/usage.ts";

/** `rates` for a caller who may see money; undefined when the query asks for neither summary. */
export function conversationRead(query: URLSearchParams, usage: UsageLog, agentId: string, conversation: string, rates: Rates | undefined): unknown {
  if (query.get("context") === "1") {
    const { calls, partial } = usage.calls.read(agentId, conversation, undefined);
    return contextView(calls, partial, thresholdSetting());
  }
  if (query.get("usage") === "1") return conversationUsage(usage.since(0, Number.MAX_SAFE_INTEGER), agentId, conversation, rates);
  return undefined;
}
