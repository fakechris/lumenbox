/**
 * Two summaries of a conversation: `GET /api/transcript?context=1`, what filled each model request (INV-3406), and
 * `GET /api/conversation-usage`, what it has used (INV-3555). The caller has checked who may read the agent.
 */

import { agentboxHome } from "../config.ts";
import { exportRedaction } from "./task-export-policy.ts";
import { markdownEntries } from "./conversation-markdown.ts";
import { exportMessages } from "./message-export.ts";
import { conversationIdOf } from "./client-api/conversations.ts";
import type { DisplayEntry } from "./transcript.ts";
import { thresholdSetting } from "../host/compaction-policy.ts";
import { contextView } from "../host/context-view.ts";
import { conversationUsage } from "../host/conversation-usage.ts";
import type { Rates } from "../host/spend.ts";
import type { UsageLog } from "../host/usage.ts";

/** `rates` for a caller who may see money; undefined when the address asks for neither summary. */
export function conversationRead(url: URL, usage: UsageLog, agentId: string, conversation: string, rates: Rates | undefined,
  display?: () => { epoch: number; entries: readonly DisplayEntry[] }): unknown {
  if (url.pathname === "/api/transcript" && url.searchParams.has("markdown") && display) {
    const history = url.searchParams.get("markdown") === "history", locale = url.searchParams.get("lang") === "zh" ? "zh" : "en";
    return { entries: markdownEntries(display().entries, history, locale, exportRedaction(agentboxHome()).text) };
  }
  if (url.pathname === "/api/transcript" && url.searchParams.has("image") && display) {
    const ids = url.searchParams.getAll("message");
    const { epoch, entries } = display();
    return exportMessages(conversationIdOf(agentId, conversation), epoch, entries, ids.length ? ids : undefined) ?? { items: [] };
  }
  if (url.pathname === "/api/transcript" && url.searchParams.get("context") === "1") {
    const { calls, partial } = usage.calls.read(agentId, conversation, undefined);
    return contextView(calls, partial, thresholdSetting());
  }
  if (url.pathname === "/api/conversation-usage") {
    const used = conversationUsage(usage.since(0, Number.MAX_SAFE_INTEGER), agentId, conversation, rates);
    return usage.unavailable() === undefined ? used : { ...used, incomplete: true }; // a ledger that cannot be read answers with no rows
  }
  return undefined;
}
