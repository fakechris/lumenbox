/**
 * The tools each defined in a module of its own (INV-3346 moved them here): offered in one place, in the order the
 * agent has always seen them, and dispatched by name before the turn engine's own tools.
 */

import { COMMENTS_TOOL, commentsTool, withCommentsTool } from "./comments-tool.ts";
import { deliverFileTool, withDeliverFileTool } from "./deliver-file-tool.ts";
import { ORG_CORRECTION_TOOL, runOrgCorrectionTool, withOrgCorrectionTool } from "./org-correction-tool.ts";
import { OUTBOX_TOOL, runOutboxTool, withOutboxTool } from "./outbox-tool.ts";
import { promoteTool, withPromoteTool } from "./promote-tool.ts";
import { reminderTool, withReminderTool } from "./reminders.ts";
import { searchHistoryTool, withSearchHistoryTool } from "./search-history-tool.ts";
import { tellTool, withTellTool } from "./tell.ts";
import type { ToolContext, ToolOutcome } from "./tools.ts";
import { VERIFY_TOOL, verifyTool, withVerifyTool } from "./verification-report.ts";

type Tools = { name: string; input_schema: unknown }[];

/** A note for later (INV-1878); search (INV-1751); a task's deliverables (INV-1663); a verification report (INV-1378);
 * proposing an organisation item (INV-1729); correcting it (INV-1730); a draft for the person to approve (INV-1739);
 * answering a comment on the work (INV-3346). */
export function withSideTools(tools: Tools): void {
  withTellTool(tools); withReminderTool(tools); withSearchHistoryTool(tools); withDeliverFileTool(tools); withVerifyTool(tools);
  withPromoteTool(tools); withOrgCorrectionTool(tools); withOutboxTool(tools); withCommentsTool(tools);
}

type Run = (context: ToolContext, input: Record<string, unknown>) => ToolOutcome | Promise<ToolOutcome>;

export const SIDE_TOOLS: Readonly<Record<string, Run>> = {
  Tell: tellTool as Run, Reminder: reminderTool as Run, SearchHistory: searchHistoryTool as Run, DeliverFile: deliverFileTool,
  [VERIFY_TOOL]: verifyTool as Run, Promote: promoteTool as Run, [ORG_CORRECTION_TOOL]: runOrgCorrectionTool as Run,
  [OUTBOX_TOOL]: runOutboxTool as Run, [COMMENTS_TOOL]: commentsTool as Run,
};
