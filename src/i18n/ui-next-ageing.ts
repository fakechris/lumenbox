/**
 * What a quiet task's row under "Needs you" says (INV-527): carry on or close it — and, when silence archives it, that it
 * will be and when (INV-2680), as the nudge in a chat says.
 */
export const UI_NEXT_AGEING: Record<string, readonly [string, string]> = {
  "ui.next.inbox.nudged": ["这项任务已一周没有进展。要继续还是结束？", "Nothing has moved on this for a week: carry on, or close it?"],
  "ui.next.inbox.nudgedArchive": ["这项任务暂时没有进展。要继续还是结束？如未回复，任务将在{when}自动归档。", "Nothing has moved on this: carry on, or close it? With no answer it is archived on {when}."],
  "ui.next.inbox.requesterSignIn": ["只有发起这项任务的成员可以标记完成或稍后提醒；任务没有记到任何成员名下时，由管理员处理。", "Only the member who requested this task can mark it done or put it off. If no member is recorded for it, an administrator can."],
};
